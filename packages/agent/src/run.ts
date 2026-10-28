import { existsSync, mkdirSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { loadVentures } from "@orbit/attribute"
import { compareTraffic, computeLanes, factsToWaiting, listWorktrees, redactSecrets, repoFolders, secretValues, type TrafficComparison } from "@orbit/collectors"
import { loadConfig } from "@orbit/daemon/config"
import {
  finishAgentRun,
  lastSuccessfulRun,
  observations,
  open,
  openAgentIssues,
  orbitHome,
  outDir,
  recordIssues,
  recordObservation,
  rfc3339,
  saveBrief,
  startAgentRun,
  utcDate,
  type AgentTrigger,
  type DB,
  type ObservationRow,
} from "@orbit/db"
import { runClaudeAgent, type AgentRunResult } from "@orbit/llm"
import { threadIdsIn } from "@orbit/llm/gmail"
import { briefingIssueInputs } from "./issues.ts"
import { acquireRunLock } from "./lock.ts"
import { encodeClaudeProjectDir } from "./roots.ts"
import { isHeadlessTranscript } from "./transcripts.ts"
import { briefingJsonSchema, type ValidBriefing } from "./schema.ts"
import { factsOutput, GMAIL_CITE_PREFIX, lanesOutput, systemPrompt, trafficOutput, userPrompt } from "./prompt.ts"
import { quoteFound, validateBriefing } from "./validate.ts"

// One briefing run for one venture. Code computes what it can (lanes, repo facts,
// traffic) and records each as an observation; the headless agent explores through
// Orbit's own tools server (which records its reads) and the founder's Gmail read tools;
// the Gmail calls are recorded from the stream afterwards; then code validates every
// citation against what was recorded and saves the brief. The model never writes
// anything but its answer.

export const PROVIDER = "claude-cli"
const DAY_MS = 86_400_000
const FIRST_RUN_EMAIL_DAYS = 14
const GMAIL = "mcp__claude_ai_Gmail__"

/** Exactly what the agent may call: Orbit's two contained tools and three Gmail reads. */
export const ALLOWED_TOOLS = [
  "mcp__orbit__exec",
  "mcp__orbit__read_file",
  `${GMAIL}search_threads`,
  `${GMAIL}get_thread`,
  `${GMAIL}get_message`,
]

// Gmail's tools other than the three reads, by exact name (task 14's findings). The
// server itself cannot be denied: that would hide the reads too.
const GMAIL_DENIED = [
  "list_labels", "list_drafts", "get_draft",
  "send_message", "reply", "forward",
  "create_draft", "update_draft", "delete_draft",
  "label_message", "label_thread", "unlabel_message", "unlabel_thread", "update_message_labels",
  "apply_sensitive_message_label", "apply_sensitive_thread_label",
  "create_label", "update_label", "delete_label",
  "trash_message", "trash_thread", "untrash_message", "untrash_thread",
  "mark_message_spam", "mark_thread_spam", "unmark_message_spam", "unmark_thread_spam",
].map((t) => GMAIL + t)

/**
 * Every other MCP server seen on the founder's machine (task 14), denied as a whole. The
 * set changes as servers are added; the adapter kills any run whose tool list holds
 * something outside ALLOWED_TOOLS, so a server missing here fails the run instead of
 * reaching the model. Add it here when that happens.
 */
export const OTHER_MCP_SERVERS = [
  "mcp__ai-continuum",
  "mcp__claude_ai_Claude_Docs",
  "mcp__claude_ai_Figma",
  "mcp__claude_ai_Google_Calendar",
  "mcp__claude_ai_Google_Drive",
  "mcp__claude_ai_Notion",
  "mcp__claude-in-chrome",
  "mcp__ide",
  "mcp__plugin_cloudflare_cloudflare-api",
  "mcp__plugin_cloudflare_cloudflare-bindings",
  "mcp__plugin_cloudflare_cloudflare-builds",
  "mcp__plugin_cloudflare_cloudflare-docs",
  "mcp__plugin_cloudflare_cloudflare-observability",
  "mcp__plugin_context7_context7",
  "mcp__plugin_continuity_continuity",
  "mcp__plugin_figma_figma",
  "mcp__plugin_github_github",
  "mcp__plugin_legal_atlassian",
  "mcp__plugin_legal_docusign",
  "mcp__plugin_legal_egnyte",
  "mcp__plugin_legal_slack",
  "mcp__plugin_neon_neon",
  "mcp__plugin_sentry_sentry",
  "mcp__plugin_stripe_stripe",
]

/** Claude Code's built-ins; --tools "" already removes them, this says so twice. */
const BUILTINS_DENIED = ["Bash", "Edit", "Write", "Read", "Grep", "Glob", "WebFetch", "WebSearch"]

export const DISALLOWED_TOOLS = [...GMAIL_DENIED, ...OTHER_MCP_SERVERS, ...BUILTINS_DENIED]

const GMAIL_OBSERVATION: Record<string, string> = {
  [`${GMAIL}search_threads`]: "gmail.search",
  [`${GMAIL}get_thread`]: "gmail.thread",
  [`${GMAIL}get_message`]: "gmail.message",
}

/**
 * This checkout's root, found by walking up to pnpm-workspace.yaml. Not a fixed number of
 * "..": inside the Next server bundle import.meta.url can point into apps/web/.next, and
 * the walk lands on the same root from there or from packages/agent/src. ORBIT_REPO wins
 * when a launcher knows better; the working directory is the last resort.
 */
export function repoRoot(from: string = fileURLToPath(import.meta.url)): string {
  const fixed = process.env.ORBIT_REPO
  if (fixed && existsSync(join(fixed, "pnpm-workspace.yaml"))) return fixed
  for (const start of [dirname(from), process.cwd()]) {
    for (let d = start; ; d = dirname(d)) {
      if (existsSync(join(d, "pnpm-workspace.yaml"))) return d
      if (dirname(d) === d) break
    }
  }
  throw new Error("cannot find the Orbit checkout (no pnpm-workspace.yaml above this file or the working directory)")
}

export type BriefingStatus = "ok" | "failed" | "partial"

export async function runBriefing(
  ventureId: string,
  trigger: AgentTrigger,
  deps: { runAgent?: typeof runClaudeAgent; now?: Date } = {},
): Promise<{ status: BriefingStatus; runId: string; error?: string }> {
  const runAgent = deps.runAgent ?? runClaudeAgent
  const now = deps.now ?? new Date()
  const config = loadConfig()
  const ventures = loadVentures()
  const venture = ventures.find((v) => v.id === ventureId)
  if (!venture) throw new Error(`unknown venture "${ventureId}"`)

  const db = open()
  // Held for the whole run, released in the finally below whatever happens.
  const release = acquireAgentLock()
  try {
    // Read before this run starts, so the window never collapses to "since now".
    const last = lastSuccessfulRun(db, venture.id)
    const emailSince = last?.started_at ?? rfc3339(new Date(now.getTime() - FIRST_RUN_EMAIL_DAYS * DAY_MS))
    const runId = startAgentRun(db, venture.id, trigger, PROVIDER)
    const fail = (error: string, r?: AgentRunResult) => {
      finishAgentRun(db, runId, { status: "failed", error, ...runStats(r) })
      return { status: "failed" as const, runId, error }
    }
    if (!release) return fail("another briefing is running")
    try {
      const folders = repoFolders(venture.folders)
      if (folders.length === 0) return fail(`venture "${venture.id}" has no repo folders`)

      const graph = computeLanes(folders, now, { sessionActivity: sessionActivity(folders) })
      const traffic = readTraffic(db, venture.id)
      const ids = {
        lanes: recordObservation(db, runId, "lanes", { folders, now: rfc3339(now) }, lanesOutput(graph)),
        facts: recordObservation(db, runId, "facts", { folders }, factsOutput(graph.facts)),
        traffic: traffic ? recordObservation(db, runId, "ga.series", { venture: venture.id, days: 14 }, trafficOutput(traffic)) : null,
      }
      // The model sees the 20 most recent open issues; the validator accepts any open one.
      const openIssues = openAgentIssues(db, venture.id, 20).map((i) => ({ id: i.id, title: i.title, kind: i.kind, last_seen: i.last_seen }))
      const issueIds = new Set(openAgentIssues(db, venture.id, -1).map((i) => i.id)) // LIMIT -1: no limit in SQLite

      const { date, dir, mcpConfigPath, runDir } = prepareRunFiles(runId, venture.id, now)

      const result = await runAgent({
        system: systemPrompt({ maxTurns: config.agent.maxTurns }),
        prompt: userPrompt({ venture, lanes: graph, facts: graph.facts, traffic, emailSince, openIssues, observationIds: ids }),
        schema: briefingJsonSchema,
        cwd: runDir,
        mcpConfigPath,
        allowedTools: ALLOWED_TOOLS,
        disallowedTools: DISALLOWED_TOOLS,
        timeoutMs: config.agent.timeoutMs,
        ...(config.agent.maxBudgetUsd !== null ? { maxBudgetUsd: config.agent.maxBudgetUsd } : {}),
      })
      keepRunOutput(db, runId, join(dir, `agent-${venture.id}-${runId}.jsonl`), result)
      if (!result.ok) return fail(result.error ?? "the agent run failed", result)

      const read = readRun(db, runId, result.json)
      const rows = read.rows
      const { valid, report } = validateBriefing(read.json, {
        observations: read.observations,
        laneIds: new Set(graph.lanes.map((l) => l.id)),
        threadIds: read.threadIds,
        ventureIds: new Set(ventures.map((v) => v.id)),
        folders: new Set(ventures.flatMap((v) => repoFolders(v.folders))),
        issueIds,
      })
      const rejected = report.reasons.find((r) => r.startsWith("schema:"))
      if (rejected) return fail(rejected, result)
      // A briefing that lost its headline, or kept nothing at all, would replace a good one
      // with a blank page. Keep the previous brief and mark the run partial instead.
      const unverified = unverifiedReason(valid)
      if (unverified) {
        const error = `briefing did not verify: ${unverified}`
        finishAgentRun(db, runId, { status: "partial", error, ...runStats(result) })
        return { status: "partial", runId, error }
      }

      // Only a briefing good enough to save is tracked, and the saved brief carries
      // the issue id each of its waiting items was recorded as. Git's facts are read
      // again now and stamped now: a page load may have recorded newer facts while the
      // agent ran, and the run-start graph would resolve them or move last_seen back.
      const recordedAt = new Date()
      const facts = factsToWaiting(computeLanes(folders, recordedAt).facts)
      const inputs = briefingIssueInputs(venture.id, facts, valid.waiting_on_you, new Map(rows.map((o) => [o.id, o])), folders)
      const issued = recordIssues(db, { ventureId: venture.id, now: recordedAt, source: `brief:${runId}`, facts: inputs.facts, agent: inputs.agent })
      inputs.agentIndex.forEach((at, k) => {
        valid.waiting_on_you[at]!.issue_id = issued.agent[k]!
      })

      saveBrief(db, {
        venture_id: venture.id,
        date,
        provider: PROVIDER,
        model: result.model,
        input_ids: rows.map((o) => o.id),
        raw_json: result.json,
        valid_json: valid,
        report,
        cost_usd: result.cost_usd,
      })
      finishAgentRun(db, runId, { status: "ok", ...runStats(result) })
      return { status: "ok", runId }
    } catch (e) {
      // A run is never left "running": whatever broke is its error.
      return fail(e instanceof Error ? e.message : String(e))
    }
  } finally {
    release?.()
    db.close()
  }
}

function unverifiedReason(b: ValidBriefing): string | null {
  if (b.headline.text === "") return "no verified headline"
  if (b.paragraph.length + b.waiting_on_you.length + b.lanes.length + b.inbox.length === 0) {
    return "no verified paragraph, waiting item, lane or inbox thread"
  }
  return null
}

export function runStats(r: AgentRunResult | undefined): { model?: string; turns?: number; cost_usd?: number } {
  if (!r) return {}
  return {
    ...(r.model !== null ? { model: r.model } : {}),
    turns: r.turns,
    ...(r.cost_usd !== null ? { cost_usd: r.cost_usd } : {}),
  }
}

// Plumbing every agent run shares (briefings here, Digs in dig.ts).

/** The one machine-wide agent lock; null when another live process holds it. */
export function acquireAgentLock(): (() => void) | null {
  mkdirSync(orbitHome(), { recursive: true })
  return acquireRunLock(join(orbitHome(), "agent.lock"))
}

/**
 * Today's out folder, the run's MCP config in it, and an empty folder for the CLI to run
 * in. Never the venture's repo: a repo's .claude/settings.json and .mcp.json would
 * otherwise load into the run, and the session would be filed under the venture's own
 * Claude Code project folder. Orbit's tools still default to the venture's first folder,
 * or to `folder` when the run is scoped to one repo.
 */
export function prepareRunFiles(
  runId: string,
  ventureId: string,
  now: Date,
  folder?: string,
): { date: string; dir: string; mcpConfigPath: string; runDir: string } {
  const date = utcDate(now)
  const dir = outDir(date)
  mkdirSync(dir, { recursive: true })
  const mcpConfigPath = join(dir, `mcp-${runId}.json`)
  writeFileSync(mcpConfigPath, JSON.stringify(mcpConfig(runId, ventureId, folder), null, 2) + "\n")
  const runDir = join(dir, `run-${runId}`)
  mkdirSync(runDir, { recursive: true })
  return { date, dir, mcpConfigPath, runDir }
}

/**
 * Raw first, so a parsing or validation bug never costs what the run said (CLAUDE.md).
 * Secrets are the one thing taken out: mail can carry a token, and none is written to
 * disk outside ~/.orbit/secrets.env and tokens/. The Gmail reads are recorded as
 * observations even when the run failed: they are what the founder's mail was read for.
 * Redacted like the tools server's output, so a quote of a secret never verifies.
 */
export function keepRunOutput(db: DB, runId: string, rawPath: string, result: AgentRunResult): void {
  const secrets = secretValues()
  writeFileSync(rawPath, result.raw ? redactSecrets(result.raw, secrets) + "\n" : "")
  for (const t of result.tools) {
    const tool = GMAIL_OBSERVATION[t.name]
    if (tool) recordObservation(db, runId, tool, t.input, redactSecrets(t.output, secrets))
  }
}

/** What the validator needs from a finished run: its observations, Gmail threads, and the answer with Gmail citations resolved. */
export function readRun(
  db: DB,
  runId: string,
  json: unknown,
): { rows: ObservationRow[]; json: unknown; observations: Map<string, string>; threadIds: Set<string> } {
  const rows = observations(db, runId)
  const gmail = rows
    .filter((o) => o.tool.startsWith("gmail."))
    .map((o) => ({ id: o.id, output: o.output, threads: threadIdsIn({ output: o.output, name: o.tool }) }))
  return {
    rows,
    json: resolveGmailCitations(json, gmail),
    observations: new Map(rows.map((o) => [o.id, o.output])),
    threadIds: new Set(gmail.flatMap((g) => g.threads)),
  }
}

/**
 * The run's only MCP server: Orbit's tools, launched with this checkout's tsx. tsx is
 * passed as a resolved file URL because a bare "tsx" resolves against the working
 * directory, which is the venture's folder, not this repo. `folder` narrows the tools to
 * one of the venture's repos.
 */
export function mcpConfig(runId: string, ventureId: string, folder?: string): { mcpServers: { orbit: { command: string; args: string[] } } } {
  const repo = repoRoot()
  // Resolved from the repo, not from this file: a bundled import.meta.url resolves nothing.
  // createRequire comes from getBuiltinModule so the Next bundler does not recognise the
  // call: it would otherwise try to bundle tsx's loader into the server, or warn.
  const { createRequire } = process.getBuiltinModule("node:module")
  const tsx = pathToFileURL(createRequire(join(repo, "package.json")).resolve("tsx")).href
  const cli = join(repo, "packages", "cli", "src", "cli.ts")
  return {
    mcpServers: {
      orbit: {
        command: process.execPath,
        args: ["--import", tsx, cli, "agent-tools", "--run", runId, "--venture", ventureId, ...(folder !== undefined ? ["--folder", folder] : [])],
      },
    },
  }
}

/**
 * Newest Claude Code session activity per checkout (main and worktrees), from the mtime
 * of the session files in its ~/.claude/projects folder. Keyed by real path, the form
 * git lists worktrees in, so computeLanes can look lanes up by their worktree.
 */
function sessionActivity(folders: string[]): Map<string, string> {
  const projects = join(homedir(), ".claude", "projects")
  const out = new Map<string, string>()
  for (const folder of folders) {
    let paths: string[] = [folder]
    try {
      paths = listWorktrees(folder).map((w) => w.path)
    } catch {
      // Unreadable repo: its lanes are missing from the map anyway.
    }
    for (const p of paths) {
      let real: string
      try {
        real = realpathSync(p)
      } catch {
        continue
      }
      let newest = 0
      for (const name of new Set([encodeClaudeProjectDir(real), encodeClaudeProjectDir(p)])) {
        newest = Math.max(newest, newestJsonl(join(projects, name)))
      }
      if (newest > 0) out.set(real, rfc3339(new Date(newest)))
    }
  }
  return out
}

/**
 * The mtime of the newest session file the founder wrote. Headless runs (a briefing, or
 * any tool driving `claude -p`) are not the founder working, so they are skipped; files
 * are checked newest first and the scan stops at the first that is not headless.
 */
function newestJsonl(dir: string): number {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return 0
  }
  const files: Array<{ path: string; mtime: number }> = []
  for (const n of names) {
    if (!n.endsWith(".jsonl")) continue
    try {
      files.push({ path: join(dir, n), mtime: statSync(join(dir, n)).mtimeMs })
    } catch {
      // Removed while listing.
    }
  }
  files.sort((a, b) => b.mtime - a.mtime)
  return files.find((f) => !isHeadlessTranscript(f.path))?.mtime ?? 0
}

type Traffic = TrafficComparison & { end: string; days: Array<{ date: string; users: number }> }

/**
 * The venture's last 14 days of visitors and the week-on-week comparison, from the
 * snapshots the GA collector wrote (never from Google here). Null with no snapshots.
 * The fortnight ends on the newest snapshot, as on the venture page.
 */
function readTraffic(db: DB, ventureId: string): Traffic | null {
  const top = db
    .prepare("SELECT captured_at, value_text FROM metric_snapshot WHERE venture_id = ? AND metric = 'top_pages_7d' ORDER BY captured_at DESC LIMIT 1")
    .get(ventureId) as { captured_at: string; value_text: string | null } | undefined
  const newest = db
    .prepare("SELECT MAX(captured_at) FROM metric_snapshot WHERE venture_id = ? AND metric = 'visitors_1d'")
    .pluck()
    .get(ventureId) as string | null
  const end = [top?.captured_at, newest].filter((x): x is string => !!x).sort().pop()
  if (!end) return null
  const t = Date.parse(end)
  const dates = Array.from({ length: 14 }, (_, i) => new Date(t - (13 - i) * DAY_MS).toISOString().slice(0, 10))
  const rows = db
    .prepare("SELECT captured_at date, value_int users FROM metric_snapshot WHERE venture_id = ? AND metric = 'visitors_1d' AND captured_at BETWEEN ? AND ?")
    .all(ventureId, dates[0], end) as Array<{ date: string; users: number | null }>
  const byDate = new Map(rows.map((r) => [r.date, r.users ?? 0]))
  const days = dates.map((date) => ({ date, users: byDate.get(date) ?? 0 }))
  let pages: TrafficComparison["top_pages"] = []
  try {
    pages = top?.value_text ? ((JSON.parse(top.value_text) as TrafficComparison).top_pages ?? []) : []
  } catch {
    // A snapshot that does not parse costs the pages, not the series.
  }
  return { ...compareTraffic(days, pages, end), end, days }
}

/**
 * Gmail results reach the model without an observation id (they come from the
 * connector, not Orbit's tools server), so it cites them as "gmail:<thread id>". Each
 * such source is pointed at the first recorded Gmail observation whose output returned
 * that thread AND holds the quote; there is no fallback to another thread's output. The
 * validator then checks the quote as for any other source; a source nothing matches
 * keeps its "gmail:" id and is rejected as unrecorded. Only ids change: the model's text
 * is never touched.
 */
function resolveGmailCitations(json: unknown, gmail: Array<{ id: string; output: string; threads: string[] }>): unknown {
  if (gmail.length === 0) return json
  const resolve = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(resolve)
    if (v === null || typeof v !== "object") return v
    const o = v as Record<string, unknown>
    if (typeof o.observation_id === "string" && o.observation_id.startsWith(GMAIL_CITE_PREFIX) && typeof o.quote === "string") {
      const thread = o.observation_id.slice(GMAIL_CITE_PREFIX.length)
      const quote = o.quote
      const match = gmail.find((g) => g.threads.includes(thread) && quoteFound(quote, g.output))
      return match ? { ...o, observation_id: match.id } : o
    }
    return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, resolve(x)]))
  }
  return resolve(json)
}

