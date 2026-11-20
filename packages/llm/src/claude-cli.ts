import { spawn } from "node:child_process"

// Runs one headless Claude Code session (`claude -p`) and turns its stream-json output
// into an AgentRunResult. The -p envelope and the stream events are an unstable surface:
// this is the only file in Orbit allowed to parse them. Everything else gets the typed
// result below.
//
// Verified against Claude Code 2.1.302 on 2026-10-27, from a scratch folder under
// os.tmpdir(), with `--tools ""` and an MCP config holding only a stub stdio server
// named "orbit" with one tool, "exec":
//
// Flags
// - `-p --output-format stream-json --verbose`: one JSON object per stdout line.
//   stream-json without --verbose is refused by the CLI.
// - `--tools ""` removes every built-in tool. With --json-schema the only non-MCP tool
//   left is "StructuredOutput", which the CLI adds itself.
// - `--json-schema <json>`: the model answers by calling StructuredOutput; the CLI
//   validates the input and puts it on the result event as `structured_output`.
// - `--max-budget-usd`: ends the run with an error result once spent (see below).
// - `--permission-mode dontAsk`: anything not in --allowedTools is denied instead of
//   prompted. Without it the session inherited the user's default mode ("auto").
// - `--settings '{"disableAllHooks":true}'`: the user's SessionStart hooks otherwise
//   run inside the session and inject their own instructions (output styles and the
//   like); this turns them off and leaves the claude.ai connectors in place.
// - There is no --max-turns flag; the run is bounded by timeoutMs and the budget.
//
// Context the session would otherwise pick up (CLAUDE.md files, auto-memory)
// - `--bare` would skip both, but it never reads OAuth: the probe answered "Not logged
//   in · Please run /login" with zero tools, so the subscription login and the Gmail
//   connector are both lost. Not usable.
// - Env CLAUDE_CODE_DISABLE_CLAUDE_MDS=1 stops every CLAUDE.md (user, project, rules,
//   nested) from loading. Verified: with a CLAUDE.md holding a marker sentence in the
//   cwd, the model repeated the marker without the variable and answered NONE with it,
//   while the six Gmail read tools stayed visible.
// - Auto-memory is off with the settings key `autoMemoryEnabled: false` (the init
//   event's `memory_paths` disappears); env CLAUDE_CODE_DISABLE_AUTO_MEMORY=1 is set as
//   well. Both names were read out of the 2.1.302 binary, then checked live.
//
// Fail closed (ToolGuard): the init event lists every tool the session can see. If that
// holds anything outside req.allowedTools (plus StructuredOutput), the run is killed
// before the model's first turn, since a missing --disallowedTools entry (a server the
// user added later) would otherwise go unnoticed. A run with no init, a malformed one,
// or model events before it is refused too, as is any tool_use outside the allowlist.
// allowedTools must name tools: a bare server entry would approve its write tools.
// A connector the founder adds later refuses a run before the model gets a turn, so
// runClaudeAgent starts again with those exact MCP tools denied (toolsToHide). The new
// session passes the same guard; nothing is ever approved this way, only hidden.
//
// Gmail connector visibility (the session's tool list is the init event's `tools`)
// - With --strict-mcp-config the claude.ai connectors are NOT loaded: tools were only
//   ["StructuredOutput", "mcp__orbit__exec"]. --restricted and `--setting-sources ""`
//   drop them too. So Orbit cannot use --strict-mcp-config and still read Gmail.
// - Without it, every MCP server the user has loads (297 tools here: plugins, user
//   servers, and the claude.ai connectors Gmail, Google Calendar, Google Drive, Notion,
//   Figma, Claude Docs). --allowedTools only pre-approves; it does not hide anything.
// - --disallowedTools DOES hide: an exact tool name removes that tool, and a bare
//   server prefix ("mcp__claude_ai_Notion") or a wildcard ("mcp__claude_ai_Notion__*")
//   removes the whole server from the init tool list. The caller must therefore deny
//   every other server and every Gmail write tool by name; the fail-closed check
//   below catches what it misses.
// - Exact Gmail tool names (prefix mcp__claude_ai_Gmail__):
//   read:  search_threads, get_thread, get_message, list_labels, list_drafts, get_draft
//   write: send_message, reply, forward, create_draft, update_draft, delete_draft,
//          label_message, label_thread, unlabel_message, unlabel_thread,
//          update_message_labels, apply_sensitive_message_label,
//          apply_sensitive_thread_label, create_label, update_label, delete_label,
//          trash_message, trash_thread, untrash_message, untrash_thread,
//          mark_message_spam, mark_thread_spam, unmark_message_spam, unmark_thread_spam
//
// Event shapes (fields this file reads; everything else is ignored)
// - {type:"system", subtype:"hook_started"|"hook_response", ...}: hook noise, skipped.
// - {type:"system", subtype:"init", model, tools[], mcp_servers[{name,status,source}]}
// - {type:"assistant", message:{model, content:[block]}}: one event per content block;
//   several events can share one message.id. Blocks: {type:"text", text},
//   {type:"thinking"}, {type:"tool_use", id, name, input}.
// - {type:"user", message:{content:[{type:"tool_result", tool_use_id, content}]}}:
//   content is a string or an array of {type:"text", text} blocks.
// - {type:"rate_limit_event"}: skipped.
// - {type:"result", subtype, is_error, num_turns, total_cost_usd, result,
//   structured_output?, errors?}: the last line. A budget stop is subtype
//   "error_max_budget_usd" with errors:["Reached maximum budget ($0.001)"]. An API
//   error (unknown model) is subtype "success" with is_error:true and the message in
//   `result`, so failure is read from is_error, never from subtype. Exit code is 1 on
//   either.
// - {type:"system", subtype:"api_retry", attempt, retry_delay_ms, error_status, error}:
//   the CLI could not reach the API and is waiting to try again (seen on 2.1.312).

export interface AgentRunRequest {
  system: string
  prompt: string
  schema: object
  cwd: string
  mcpConfigPath: string
  allowedTools: string[]
  disallowedTools: string[]
  timeoutMs: number
  maxBudgetUsd?: number
}

export interface ToolEvent {
  name: string
  input: unknown
  output: string
}

export interface AgentRunResult {
  ok: boolean
  json: unknown | null
  raw: string
  tools: ToolEvent[]
  turns: number
  cost_usd: number | null
  model: string | null
  error: string | null
  /** The run timed out before the model answered at all, so trying later costs nothing. */
  transient?: boolean
}

const NOT_FOUND = "claude CLI not found on PATH"
const NO_RESULT = "the CLI ended without a result event"
const NO_JSON = "the final answer held no JSON"
const NO_INIT = "no init event: tool list unverified"
// Far above any real briefing run; past it something is looping.
export const MAX_STDOUT_CHARS = 20 * 1024 * 1024
// The CLI's own tool for --json-schema answers; its input is structured_output, not a
// tool the agent used.
const STRUCTURED_OUTPUT = "StructuredOutput"
const UNEXPECTED_TOOLS = "unexpected tools visible: "
// One start to find new connectors, one to confirm they are gone, one in case more
// connected in between. Past that the refusal stands.
const MAX_STARTS = 3

type Json = Record<string, unknown>

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v)

// Watches a run's events against the request's allowlist. The init event lists every
// tool the session can see; a run whose list was never checked (no init, a malformed
// one, or events before it) is refused, and so is any call to a tool outside the list.
// It is the second wall behind --disallowedTools, which the caller has to keep complete.
export class ToolGuard {
  private allowed: Set<string>
  private initSeen = false

  constructor(allowedTools: string[]) {
    this.allowed = new Set([...allowedTools, STRUCTURED_OUTPUT])
  }

  // The refusal this event earns, or null.
  check(e: Json): string | null {
    if (e.type === "system") {
      if (e.subtype !== "init" && !("tools" in e)) return null
      if (!Array.isArray(e.tools)) return `malformed ${String(e.subtype ?? "system")} event: tool list unverified`
      const extra = e.tools.map(String).filter((t) => !this.allowed.has(t))
      if (extra.length > 0) return `${UNEXPECTED_TOOLS}${extra.join(", ")}`
      if (e.subtype === "init") this.initSeen = true
      return null
    }
    if (e.type !== "assistant" && e.type !== "user" && e.type !== "result") return null
    if (!this.initSeen) return `${String(e.type)} event before init: tool list unverified`
    if (e.type === "assistant" && isObject(e.message) && Array.isArray(e.message.content)) {
      for (const b of e.message.content) {
        if (isObject(b) && b.type === "tool_use" && !this.allowed.has(String(b.name))) return `disallowed tool called: ${String(b.name)}`
      }
    }
    return null
  }

  // The refusal for a stream that has ended, or null.
  end(): string | null {
    return this.initSeen ? null : NO_INIT
  }
}

const parseLine = (line: string): Json | null => {
  try {
    const e: unknown = JSON.parse(line)
    return isObject(e) ? e : null
  } catch {
    return null
  }
}

// With allowedTools, the stream also has to pass a ToolGuard: a refusal makes the run
// fail with that reason, whatever the result event said.
export function parseStream(lines: string[], allowedTools?: string[]): AgentRunResult {
  const r = parse(lines)
  if (allowedTools === undefined) return r
  const guard = new ToolGuard(allowedTools)
  for (const line of lines) {
    const e = parseLine(line)
    const refusal = e && guard.check(e)
    if (refusal) return { ...r, ok: false, json: null, error: refusal }
  }
  const refusal = guard.end()
  return refusal ? { ...r, ok: false, json: null, error: refusal } : r
}

function parse(lines: string[]): AgentRunResult {
  let model: string | null = null
  let lastText: string | null = null
  let result: Json | null = null
  const tools: ToolEvent[] = []
  const byId = new Map<string, ToolEvent>()

  for (const line of lines) {
    const e = parseLine(line)
    if (e === null) continue

    if (e.type === "system" && e.subtype === "init" && typeof e.model === "string") {
      model = e.model
    } else if (e.type === "assistant" && isObject(e.message)) {
      const m = e.message
      // "<synthetic>" marks a message the CLI wrote itself (API errors), not a model.
      if (model === null && typeof m.model === "string" && m.model !== "<synthetic>") model = m.model
      for (const b of Array.isArray(m.content) ? m.content : []) {
        if (!isObject(b)) continue
        if (b.type === "text" && typeof b.text === "string") lastText = b.text
        if (b.type === "tool_use" && typeof b.name === "string" && b.name !== STRUCTURED_OUTPUT) {
          const t: ToolEvent = { name: b.name, input: b.input ?? null, output: "" }
          tools.push(t)
          if (typeof b.id === "string") byId.set(b.id, t)
        }
      }
    } else if (e.type === "user" && isObject(e.message) && Array.isArray(e.message.content)) {
      for (const b of e.message.content) {
        if (!isObject(b) || b.type !== "tool_result" || typeof b.tool_use_id !== "string") continue
        const t = byId.get(b.tool_use_id)
        if (t) t.output = resultText(b.content)
      }
    } else if (e.type === "result") {
      result = e
    }
  }

  const raw = lines.join("\n")
  const base = { raw, tools, model }
  if (result === null) return { ...base, ok: false, json: null, turns: 0, cost_usd: null, error: NO_RESULT }

  const turns = typeof result.num_turns === "number" ? result.num_turns : 0
  const cost_usd = typeof result.total_cost_usd === "number" ? result.total_cost_usd : null
  if (result.is_error === true) {
    return { ...base, ok: false, json: null, turns, cost_usd, error: errorText(result) }
  }
  const json = result.structured_output ?? (lastText === null ? null : jsonText(lastText))
  if (json === null || json === undefined) return { ...base, ok: false, json: null, turns, cost_usd, error: NO_JSON }
  return { ...base, ok: true, json, turns, cost_usd, error: null }
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .map((b) => (isObject(b) ? (b.type === "text" && typeof b.text === "string" ? b.text : `[${String(b.type)}]`) : ""))
    .join("\n")
}

function errorText(result: Json): string {
  const errors = Array.isArray(result.errors) ? result.errors.filter((x): x is string => typeof x === "string") : []
  if (errors.length > 0) return errors.join("; ")
  if (typeof result.result === "string" && result.result.trim() !== "") return result.result.trim()
  return `the CLI reported an error (${String(result.subtype ?? "unknown")})`
}

// The fallback when a run has no structured_output: the model's last text, which may be
// wrapped in a markdown code fence.
function jsonText(text: string): unknown | null {
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n?```\s*$/.exec(text.trim())
  try {
    return JSON.parse(fenced ? fenced[1]! : text)
  } catch {
    return null
  }
}

export function buildArgs(req: AgentRunRequest): string[] {
  const args = [
    "-p",
    "--output-format", "stream-json",
    "--verbose",
    // Without this every run saves its transcript under ~/.claude/projects for its cwd,
    // where the next run's roots and session-activity scan would find it: the agent could
    // then quote its own earlier, unverified prose (and the mail bodies it read) back as
    // evidence, and a briefing would count as the founder working.
    "--no-session-persistence",
    "--tools", "",
    "--mcp-config", req.mcpConfigPath,
    "--json-schema", JSON.stringify(req.schema),
    "--system-prompt", req.system,
    "--permission-mode", "dontAsk",
    "--settings", JSON.stringify({ disableAllHooks: true, autoMemoryEnabled: false }),
  ]
  if (req.allowedTools.length > 0) args.push("--allowedTools", req.allowedTools.join(","))
  if (req.disallowedTools.length > 0) args.push("--disallowedTools", req.disallowedTools.join(","))
  if (req.maxBudgetUsd !== undefined) args.push("--max-budget-usd", String(req.maxBudgetUsd))
  return args
}

// An allowedTools entry with no tool after the server ("mcp__claude_ai_Gmail") would
// let --allowedTools approve the whole server, write tools included.
function wholeServerEntries(allowedTools: string[]): string[] {
  return allowedTools.filter((t) => t.startsWith("mcp__") && !t.slice("mcp__".length).includes("__"))
}

// The CLI's environment: Orbit's own, minus API keys, so a run always bills the
// founder's subscription login and never switches to an API key without anyone
// noticing; plus the two variables that keep every CLAUDE.md and the auto-memory out
// of the session (the venture repo's agent instructions are not Orbit's, and memory
// would carry one run's context into the next).
export function childEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = {} as NodeJS.ProcessEnv // Next's types in the web app make NODE_ENV mandatory
  for (const [k, v] of Object.entries(base)) {
    if (k.endsWith("_API_KEY") || k === "ANTHROPIC_AUTH_TOKEN") continue
    env[k] = v
  }
  env.CLAUDE_CODE_DISABLE_CLAUDE_MDS = "1"
  env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1"
  return env
}

const refusedResult = (error: string): AgentRunResult => ({ ok: false, json: null, raw: "", tools: [], turns: 0, cost_usd: null, model: null, error })

// The tools a refused run should start again without. Only a refusal that came before
// any model event, and only MCP tools named in full: a list that changes mid-run, or an
// unexpected built-in, stays a refusal.
function toolsToHide(r: AgentRunResult, req: AgentRunRequest): string[] {
  if (!r.error?.startsWith(UNEXPECTED_TOOLS)) return []
  const events = r.raw.split("\n").map(parseLine)
  if (events.some((e) => e?.type === "assistant" || e?.type === "user" || e?.type === "result")) return []
  const known = new Set([...req.allowedTools, STRUCTURED_OUTPUT, ...req.disallowedTools])
  const extra = new Set(events.flatMap((e) => (e?.type === "system" && Array.isArray(e.tools) ? e.tools.map(String) : [])).filter((t) => !known.has(t)))
  return [...extra].every((t) => /^mcp__[^\s,]+__[^\s,]+$/.test(t)) ? [...extra] : []
}

export async function runClaudeAgent(req: AgentRunRequest, spawnImpl: typeof spawn = spawn): Promise<AgentRunResult> {
  const whole = wholeServerEntries(req.allowedTools)
  if (whole.length > 0) return refusedResult(`allowedTools must name tools, not whole servers: ${whole.join(", ")}`)

  let current = req
  for (let start = 1; ; start++) {
    const r = await runOnce(current, spawnImpl)
    const hide = start < MAX_STARTS ? toolsToHide(r, current) : []
    if (hide.length === 0) return r
    current = { ...current, disallowedTools: [...current.disallowedTools, ...hide] }
  }
}

function runOnce(req: AgentRunRequest, spawnImpl: typeof spawn): Promise<AgentRunResult> {
  return new Promise((resolve) => {
    // detached makes the CLI the head of its own process group, so a kill also takes
    // down the MCP servers it started.
    const child = spawnImpl("claude", buildArgs(req), { cwd: req.cwd, env: childEnv(), stdio: ["pipe", "pipe", "pipe"], detached: true, shell: false })
    const guard = new ToolGuard(req.allowedTools)
    let stdout = ""
    let pending = ""
    let stderr = ""
    let timedOut = false
    let refused: string | undefined
    let spawnError: NodeJS.ErrnoException | undefined
    let settled = false

    const kill = () => {
      try {
        if (child.pid === undefined) throw new Error("no pid")
        process.kill(-child.pid, "SIGKILL")
      } catch {
        child.kill("SIGKILL")
      }
    }
    const refuse = (reason: string) => {
      if (refused !== undefined) return
      refused = reason
      kill()
    }

    // Decoded as a stream so a character split across two chunks stays whole.
    child.stdout?.setEncoding("utf8")
    child.stderr?.setEncoding("utf8")
    // Every event is checked as it arrives, so a refusal stops the run before the model
    // gets a turn (or another one). finish() checks the whole stream again.
    child.stdout?.on("data", (text: string) => {
      if (refused !== undefined) return
      stdout += text
      if (stdout.length > MAX_STDOUT_CHARS) return refuse(`output passed ${MAX_STDOUT_CHARS / 1024 / 1024} MB`)
      pending += text
      const lines = pending.split("\n")
      pending = lines.pop() ?? ""
      for (const line of lines) {
        const e = parseLine(line)
        const refusal = e && guard.check(e)
        if (refusal) return refuse(refusal)
      }
    })
    child.stderr?.on("data", (text: string) => {
      if (stderr.length < MAX_STDOUT_CHARS) stderr += text
    })
    // The prompt goes on stdin: it can be long, and argv is visible to every process.
    child.stdin?.on("error", () => {
      // EPIPE when the CLI exits before reading; the exit path reports why.
    })
    child.stdin?.end(req.prompt)

    const timer = setTimeout(() => {
      timedOut = true
      kill()
    }, req.timeoutMs)

    const finish = (code: number | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      const lines = stdout.split("\n").filter((l) => l.trim() !== "")
      const fail = (error: string) => resolve({ ...parse(lines), ok: false, json: null, error })
      if (spawnError) return fail(spawnError.code === "ENOENT" ? NOT_FOUND : spawnError.message)
      if (refused) return fail(refused)
      if (timedOut) {
        const events = lines.map(parseLine)
        const answered = events.some((e) => e?.type === "assistant")
        const retries = events.filter((e) => e?.type === "system" && e.subtype === "api_retry").length
        const error = `timed out after ${Math.round(req.timeoutMs / 1000)} s${!answered && retries > 0 ? `: the API never answered (${retries} retries)` : ""}`
        return resolve({ ...parse(lines), ok: false, json: null, error, ...(answered ? {} : { transient: true }) })
      }
      if (code !== 0 && !lines.some((l) => parseLine(l)?.type === "result")) {
        const tail = stderr.trim().split("\n").slice(-5).join("\n")
        return fail(`claude exited with code ${code}${tail ? `: ${tail}` : ""}`)
      }
      // Covers what the live check could not: a last line with no newline, and a
      // stream that ended without ever showing init.
      resolve(parseStream(lines, req.allowedTools))
    }

    child.on("error", (e: NodeJS.ErrnoException) => {
      spawnError = e
      if (child.pid === undefined) finish(null)
    })
    child.on("close", (code: number | null) => finish(code))
  })
}

export async function claudeDoctor(spawnImpl: typeof spawn = spawn): Promise<{ ok: boolean; detail: string }> {
  return new Promise((resolve) => {
    const child = spawnImpl("claude", ["--version"], { stdio: ["ignore", "pipe", "pipe"], shell: false })
    let out = ""
    let err = ""
    let settled = false
    const done = (r: { ok: boolean; detail: string }) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(r)
    }
    const timer = setTimeout(() => {
      child.kill("SIGKILL")
      done({ ok: false, detail: "claude --version did not answer within 10 s" })
    }, 10_000)
    child.stdout?.setEncoding("utf8")
    child.stderr?.setEncoding("utf8")
    child.stdout?.on("data", (text: string) => (out += text))
    child.stderr?.on("data", (text: string) => (err += text))
    child.on("error", (e: NodeJS.ErrnoException) => done({ ok: false, detail: e.code === "ENOENT" ? NOT_FOUND : e.message }))
    child.on("close", (code: number | null) => {
      if (code === 0 && out.trim() !== "") done({ ok: true, detail: out.trim() })
      else done({ ok: false, detail: err.trim() || `claude --version exited with code ${code}` })
    })
  })
}
