import { basename, join } from "node:path"
import { loadVentures } from "@orbit/attribute"
import { redactSecrets, repoFolders, secretValues } from "@orbit/collectors"
import { loadConfig } from "@orbit/daemon/config"
import {
  finishAgentRun,
  getIssue,
  issueDigs,
  issueSightings,
  open,
  recordObservation,
  rfc3339,
  saveDig,
  startAgentRun,
  type IssueRow,
  type SightingRow,
} from "@orbit/db"
import { runClaudeAgent, type AgentRunResult } from "@orbit/llm"
import { GMAIL_CITE_PREFIX, UNTRUSTED_DATA } from "./prompt.ts"
import {
  acquireAgentLock,
  ALLOWED_TOOLS,
  DISALLOWED_TOOLS,
  keepRunOutput,
  PROVIDER,
  prepareRunFiles,
  readRun,
  runStats,
} from "./run.ts"
import { digJsonSchema, type ValidDig } from "./schema.ts"
import { validateDig } from "./validate.ts"

// A Dig: a short, read-only agent run about one issue. Same CLI, tools, lock and
// validator as a briefing; the issue and its history are recorded as the run's first
// observation so the model can cite them, and only a Dig whose citations verify is
// saved. A Dig never resolves an issue; only a briefing or git facts do.

/** Sightings shown to the model, newest first. */
const SIGHTINGS_SHOWN = 20

export type DigStatus = "ok" | "failed" | "partial"

export async function runDig(
  issueId: string,
  deps: { runAgent?: typeof runClaudeAgent; now?: Date } = {},
): Promise<{ status: DigStatus; runId: string | null; digId: string | null; error?: string }> {
  const runAgent = deps.runAgent ?? runClaudeAgent
  const now = deps.now ?? new Date()
  const config = loadConfig()
  const db = open()
  try {
    // Checked before any run starts: a stale link or a typo costs nothing.
    const issue = getIssue(db, issueId)
    if (!issue) return { status: "failed", runId: null, digId: null, error: `unknown issue ${issueId}` }
    const venture = loadVentures().find((v) => v.id === issue.venture_id)
    if (!venture) return { status: "failed", runId: null, digId: null, error: `unknown venture "${issue.venture_id}" for issue ${issueId}` }

    // Held for the whole run, released in the finally below whatever happens.
    const release = acquireAgentLock()
    try {
      const runId = startAgentRun(db, venture.id, "dig", PROVIDER)
      const fail = (error: string, r?: AgentRunResult) => {
        finishAgentRun(db, runId, { status: "failed", error, ...runStats(r) })
        return { status: "failed" as const, runId, digId: null, error }
      }
      try {
        // Recorded first, whatever happens next: it is also how the issue's panel finds
        // this run, to say why a Dig that did not finish failed. Redacted like every
        // other read, since sightings carry text from mail and docs.
        const sightings = issueSightings(db, issue.id).slice(0, SIGHTINGS_SHOWN)
        const output = redactSecrets(issueOutput(issue, sightings), secretValues())
        const issueObs = recordObservation(db, runId, "issue", { issue: issue.id }, output)
        if (!release) return fail("another agent run is in progress")
        const folders = repoFolders(venture.folders)
        if (folders.length === 0) return fail(`venture "${venture.id}" has no repo folders`)
        // The issue's own repo when it is still one of the venture's; otherwise all of them.
        const folder = issue.repo !== null ? folders.find((f) => basename(f) === issue.repo) : undefined

        const lastDig = issueDigs(db, issue.id)[0] ?? null

        const { dir, mcpConfigPath, runDir } = prepareRunFiles(runId, venture.id, now, folder)
        const result = await runAgent({
          system: digSystemPrompt({ maxTurns: Math.ceil(config.agent.maxTurns / 2) }),
          prompt: digPrompt({
            venture: { id: venture.id, name: venture.name },
            folders: folder !== undefined ? [folder] : folders,
            issue,
            issueObservation: { id: issueObs, output },
            lastDig: lastDig && { created_at: lastDig.created_at, valid_json: lastDig.valid_json },
          }),
          schema: digJsonSchema,
          cwd: runDir,
          mcpConfigPath,
          allowedTools: ALLOWED_TOOLS,
          disallowedTools: DISALLOWED_TOOLS,
          timeoutMs: config.agent.timeoutMs,
          ...(config.agent.maxBudgetUsd !== null ? { maxBudgetUsd: config.agent.maxBudgetUsd } : {}),
        })
        keepRunOutput(db, runId, join(dir, `dig-${venture.id}-${runId}.jsonl`), result)
        if (!result.ok) return fail(result.error ?? "the agent run failed", result)

        const read = readRun(db, runId, result.json)
        const { valid, report } = validateDig(read.json, { observations: read.observations, issueObservationId: issueObs })
        const rejected = report.reasons.find((r) => r.startsWith("schema:"))
        if (rejected) return fail(rejected, result)
        // Nothing verified says nothing; the last good Dig stays the one shown.
        const unverified = unverifiedReason(valid)
        if (unverified) {
          const error = `dig did not verify: ${unverified}`
          finishAgentRun(db, runId, { status: "partial", error, ...runStats(result) })
          return { status: "partial", runId, digId: null, error }
        }

        const digId = saveDig(db, {
          issue_id: issue.id,
          run_id: runId,
          created_at: rfc3339(),
          valid_json: JSON.stringify(valid),
          report: JSON.stringify(report),
        })
        finishAgentRun(db, runId, { status: "ok", ...runStats(result) })
        return { status: "ok", runId, digId }
      } catch (e) {
        // A run is never left "running": whatever broke is its error.
        return fail(e instanceof Error ? e.message : String(e))
      }
    } finally {
      release?.()
    }
  } finally {
    db.close()
  }
}

function unverifiedReason(d: ValidDig): string | null {
  return d.status_line.text === "" && d.latest.length === 0 ? "no verified status line or paragraph" : null
}

/** The issue observation's output: the issue and what each sighting said, newest first. */
function issueOutput(issue: IssueRow, sightings: SightingRow[]): string {
  return JSON.stringify(
    {
      issue: {
        id: issue.id,
        origin: issue.origin,
        kind: issue.kind,
        title: issue.title,
        repo: issue.repo,
        first_seen: issue.first_seen,
        last_seen: issue.last_seen,
        resolved_at: issue.resolved_at,
      },
      sightings: sightings.map((s) => ({ seen_at: s.seen_at, source: s.source, title: s.title, context: s.context })),
    },
    null,
    2,
  )
}

export function digSystemPrompt(budget: { maxTurns: number }): string {
  return `You look into one issue that is waiting on a founder and say where it stands now: still open, looks done, or unclear; what happened lately; and the one next step.

${UNTRUSTED_DATA}

Your tools:
- mcp__orbit__exec runs one read-only command (git, ls, cat, head, tail, wc, find, rg, grep and a few more) inside the folders you are given, their worktrees and their Claude Code session folders. There is no shell: argv is a list, and pipes, globs and redirects mean nothing.
- mcp__orbit__read_file reads a text file inside those folders as numbered lines.
- mcp__claude_ai_Gmail__search_threads, mcp__claude_ai_Gmail__get_thread and mcp__claude_ai_Gmail__get_message read the founder's email, if they are available. Search only for threads about this issue.

You have at most ${budget.maxTurns} turns. Start from the issue's own words, then look for what changed since it was last seen: recent commits and merges, the newest Claude Code sessions, notes and docs, and email about it. Stop as soon as you can say where it stands.

Citations:
- Every tool result starts with "[obs:<id>]". Cite every sentence with sources: the observation_id is that id, and the quote is text copied verbatim from that result (at least a few words, without the [obs:<id>] prefix). A sentence you cannot support with a verbatim quote must not be written.
- Gmail results carry no [obs:<id>] prefix. Cite them with observation_id "${GMAIL_CITE_PREFIX}<thread id>" and a verbatim quote from the result.
- The issue record (the first observation, recorded by code) says what was seen before, not where the issue stands now. status_line must cite at least one other result you read in this run; a status line that cites only the issue record is dropped.
- The last Dig, if you are shown one, is not a source. Check its claims again before repeating them. Code checks every id and quote and drops what it cannot find.

status is "open" when the issue still waits on the founder, "looks_done" when what you read shows it was handled, and "unclear" when you cannot tell. status_line says why in one short sentence. latest is at most 4 short paragraphs on what happened lately, newest first. next_step is the one next step in one short sentence, or null when the issue looks done or nothing says what comes next.

You only read. Never propose sending, replying, drafting, deleting, labelling, committing, pushing, merging or changing anything on the founder's behalf.

Write in plain language with real numbers from what you read (dates, counts), short sentences, no hype. Do not use em-dashes.

When you are done, answer with the Dig JSON.`
}

export function digPrompt(input: {
  venture: { id: string; name: string }
  folders: string[]
  issue: IssueRow
  issueObservation: { id: string; output: string }
  lastDig: { created_at: string; valid_json: string } | null
}): string {
  const { venture, folders, issue, issueObservation: obs, lastDig } = input
  const parts = [
    [
      `Venture: ${venture.name} (id "${venture.id}")`,
      `Folders to read: ${folders.join(", ")}`,
      `Issue: ${issue.title} (${issue.kind}, first seen ${issue.first_seen}, last seen ${issue.last_seen})`,
    ].join("\n"),
    `The issue and what each briefing or git check said about it, newest first, recorded by code:\n[obs:${obs.id}] ${obs.output}`,
    lastDig
      ? `The last Dig, from ${lastDig.created_at}, for context only (not a source):\n${lastDig.valid_json}`
      : "Last Dig: none.",
    "Look into it, then answer with the Dig JSON.",
  ]
  return parts.join("\n\n")
}
