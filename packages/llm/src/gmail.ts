/**
 * The one reader of the Gmail connector's output (CLAUDE.md: unstable surfaces
 * are parsed in exactly one adapter file). The connector belongs to Claude, not
 * Orbit, and its JSON can change without notice, so every caller (the briefing
 * run checking thread ids, the venture page showing a thread) goes through here.
 * Pure and dependency-free, exported as "@orbit/llm/gmail", so a page can use it
 * without pulling in claude-cli.ts or the MCP SDK.
 *
 * Shapes verified against the connector's real search_threads and get_thread
 * output on 2026-10-27. Only a call's OUTPUT is read, never its input: the model
 * chose the input, and a get_thread on an id it invented must never make a
 * thread look real. Output that does not parse as a JSON object, or that
 * carries an `error` field, yields nothing.
 */

/** A recorded call: the connector's tool name or Orbit's observation name ("gmail.thread"). */
export interface GmailCall {
  name: string
  output: string
}

export interface GmailThread {
  id: string
  subject: string | null
  /** Sender of the thread's first message, as the connector wrote it. */
  from: string | null
  /** Time of the newest message that carries one, as written (RFC 3339 in practice). */
  last_at: string | null
  /** Gmail labels on the newest message. */
  labels: string[]
  /** The newest message carries SENT: the founder had the last word. */
  sent: boolean
  /** The connector's snippet for the thread or its newest message, when it gave one. */
  snippet: string | null
}

type Obj = Record<string, unknown>

const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v)
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null)

/** The parsed output, or null when it is not a successful JSON object. */
function parseOutput(output: string): Obj | null {
  let v: unknown
  try {
    v = JSON.parse(output)
  } catch {
    return null
  }
  return isObj(v) && !("error" in v) ? v : null
}

const isThreadRead = (name: string) => name.endsWith("get_thread") || name === "gmail.thread"
const isMessageRead = (name: string) => name.endsWith("get_message") || name === "gmail.message"
const isSearch = (name: string) => name.endsWith("search_threads") || name === "gmail.search"

const THREAD_KEY = /^thread_?id$/i

/**
 * Gmail thread ids a recorded call's output returned: threadId / thread_id fields,
 * the ids of a search's `threads` list, and a fetched thread's own id. Text inside
 * an email ("thread id: x") is never an id.
 */
export function threadIdsIn(e: GmailCall): string[] {
  const output = parseOutput(e.output)
  if (!output) return []
  const found = new Set<string>()
  const walk = (v: unknown, depth: number) => {
    if (depth > 8 || v === null || typeof v !== "object") return
    if (Array.isArray(v)) {
      for (const x of v) walk(x, depth + 1)
      return
    }
    for (const [k, x] of Object.entries(v)) {
      if (THREAD_KEY.test(k) && typeof x === "string" && x) found.add(x)
      else if (k === "threads" && Array.isArray(x)) {
        for (const t of x) if (isObj(t) && typeof t.id === "string") found.add(t.id)
      }
      walk(x, depth + 1)
    }
  }
  const ownId = output.id
  if (isThreadRead(e.name) && typeof ownId === "string" && ownId) found.add(ownId)
  walk(output, 0)
  return [...found]
}

function message(m: Obj) {
  const labels = Array.isArray(m.labelIds) ? m.labelIds.filter((x): x is string => typeof x === "string") : []
  return {
    subject: str(m.subject),
    from: str(m.sender) ?? str(m.from),
    date: str(m.date),
    labels,
    snippet: str(m.snippet),
  }
}

function summarise(id: string | null, t: Obj, messages: Obj[]): GmailThread | null {
  if (!id) return null
  const ms = messages.map(message)
  const last = ms.at(-1)
  return {
    id,
    subject: ms.find((m) => m.subject)?.subject ?? null,
    from: ms[0]?.from ?? null,
    last_at: [...ms].reverse().find((m) => m.date)?.date ?? null,
    labels: last?.labels ?? [],
    sent: last?.labels.includes("SENT") ?? false,
    snippet: str(t.snippet) ?? last?.snippet ?? null,
  }
}

const messagesOf = (t: Obj): Obj[] => (Array.isArray(t.messages) ? t.messages.filter(isObj) : [])

/**
 * The threads a recorded call returned, summarised: a search's list, a fetched
 * thread, or the thread a fetched message belongs to (keyed by its threadId,
 * never the message id).
 */
export function threadSummaries(e: GmailCall): GmailThread[] {
  const output = parseOutput(e.output)
  if (!output) return []
  if (isSearch(e.name)) {
    const list = Array.isArray(output.threads) ? output.threads.filter(isObj) : []
    return list.map((t) => summarise(str(t.id) ?? str(t.threadId), t, messagesOf(t))).filter((t): t is GmailThread => t !== null)
  }
  if (isThreadRead(e.name)) {
    const t = summarise(str(output.id) ?? str(output.threadId), output, messagesOf(output))
    return t ? [t] : []
  }
  if (isMessageRead(e.name)) {
    const t = summarise(str(output.threadId) ?? str(output.thread_id), output, [output])
    return t ? [t] : []
  }
  return []
}
