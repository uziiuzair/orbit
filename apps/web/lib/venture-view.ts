import type { ValidBriefing, ValidSource } from "@orbit/agent"
import type { Lane, LaneGraph, LaneState, RepoFacts } from "@orbit/collectors"
import type { ObservationRow } from "@orbit/db"
import { age, daysSince } from "./orbit-layout.ts"

/**
 * The venture page's words when there is no briefing to supply them. Pure and
 * code-only: every phrase here is read straight off git facts, so it can be
 * shown before the agent has run and can never claim more than git knows.
 * The agent's briefing replaces the sentence and adds to Waiting; these stay
 * as the floor beneath it. The briefing's own words pass through here too, so
 * that every link and label beside them is built by code from what was
 * recorded, never from what the model wrote.
 */

export interface SourceRef {
  /** Where it came from, in full: a path:line, a command, an email subject. */
  label: string
  /** The short form printed on the marker; the label when absent. */
  mark?: string
  href: string | null
  quote: string | null
  /** False when the validator did not find the quote in the recorded output. */
  verified?: boolean
}

export interface WaitingItem {
  key: string
  title: string
  context: string
  kind: "decide" | "approve" | "push" | "reply" | "risk"
  sources: SourceRef[]
  origin: "facts" | "agent"
  /** The branch or worktree a facts item is about, so the agent's copy of it can be told apart. */
  subject?: string
}

export interface Sentence {
  before: string
  hot: string
  after: string
}

/** What the lane map and the story beneath it say about one lane. */
export interface LaneStoryData {
  lane_id: string
  state: LaneState
  /** The branch's last path segment, shown beside the label in small mono. */
  short: string
  /**
   * What the lane was, the map's primary label: the briefing's headline, else
   * the descriptive part of the merge subject, else the branch name.
   */
  label: string
  /** A plain-language line for the lane, or null when neither git nor the briefing has one. */
  headline: string | null
  title: string
  body: string
  /** Something waiting on this lane, in the time accent; null when nothing is. */
  note: string | null
  sources: SourceRef[]
}

const DAY_MS = 86_400_000

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

// Not node:path: the status line imports noDash from here into the browser.
const folderName = (path: string) => path.replace(/\/+$/, "").split("/").at(-1) || path

/** Whole days the lane map covers, rounded, never zero. */
export function windowDays(graph: LaneGraph): number {
  const span = Date.parse(graph.now) - Date.parse(graph.window_start)
  return Math.max(1, Math.round(span / DAY_MS))
}

export function factsToWaiting(facts: RepoFacts[]): WaitingItem[] {
  // One repo is the common case; only a venture with several needs each title
  // to say which repo it means.
  const many = facts.length > 1
  const inRepo = (f: RepoFacts) => (many ? ` in ${f.repo}` : "")
  const gitSource = (f: RepoFacts, quote: string | null = null): SourceRef => ({ label: `git · ${f.repo}`, href: null, quote })

  const push: WaitingItem[] = []
  const risk: WaitingItem[] = []
  const decide: WaitingItem[] = []
  for (const f of facts) {
    if (f.unpushed === null) {
      push.push({
        key: `${f.repo}:no-remote`,
        title: `${f.trunk} has no remote${inRepo(f)}`,
        context: "Nothing on it has left this Mac. A lost or wiped disk takes all of it.",
        kind: "push",
        sources: [gitSource(f, `${f.trunk} has no upstream branch`)],
        origin: "facts",
        subject: f.trunk,
      })
    } else if (f.unpushed > 0) {
      push.push({
        key: `${f.repo}:push`,
        title: `Push ${f.trunk}${inRepo(f)}`,
        context: `${plural(f.unpushed, "commit is", "commits are")} only on this Mac.`,
        kind: "push",
        sources: [gitSource(f, `${f.trunk} is ${plural(f.unpushed, "commit", "commits")} ahead of its upstream`)],
        origin: "facts",
        subject: f.trunk,
      })
    }
    for (const d of f.dirty) {
      const where = folderName(d.worktree)
      risk.push({
        key: `${f.repo}:dirty:${d.worktree}`,
        title: `Uncommitted work in ${where}`,
        context: `${plural(d.files, "uncommitted file", "uncommitted files")} in ${where}`,
        kind: "risk",
        sources: [gitSource(f, d.worktree)],
        origin: "facts",
        subject: where,
      })
    }
    for (const w of f.removable_worktrees) {
      decide.push({
        key: `${f.repo}:removable:${w}`,
        title: `Remove the merged worktree ${folderName(w)}?`,
        context: `Its branch is already in ${f.trunk}. The folder is still on disk and can go once you are sure.`,
        kind: "decide",
        sources: [gitSource(f, w)],
        origin: "facts",
        subject: folderName(w),
      })
    }
  }
  // Unpushed work is the costliest to ignore, then work not yet committed,
  // then housekeeping.
  return [...push, ...risk, ...decide]
}

export function fallbackSentence(name: string, graph: LaneGraph, waiting: WaitingItem[]): Sentence {
  // No repo means no lanes and no window: "nothing has moved" would be a claim
  // git cannot make. Say what the briefing has to go on instead.
  if (graph.facts.length === 0) {
    return { before: `${name} has `, hot: "no git repository", after: " to read, so its briefing relies on docs and email." }
  }
  if (waiting.length > 0) {
    return { before: `${name} has `, hot: `${plural(waiting.length, "thing", "things")} waiting on you`, after: "." }
  }
  const days = windowDays(graph)
  const count = (s: LaneState) => graph.lanes.filter((l) => l.state === s).length
  const open = count("open")
  const merged = count("merged")
  const idle = count("idle")
  if (open > 0) return { before: `${name} has `, hot: `${plural(open, "lane", "lanes")} in flight`, after: ", and nothing waiting on you." }
  if (merged > 0) {
    return { before: `${name} landed `, hot: plural(merged, "lane", "lanes"), after: ` in the last ${days} days, and nothing waits on you.` }
  }
  if (idle > 0) return { before: `${name} has `, hot: `${plural(idle, "idle lane", "idle lanes")}`, after: ", and nothing waiting on you." }
  return { before: `Nothing has moved on ${name} in the last `, hot: `${days} days`, after: "." }
}

/**
 * The words a merge commit carries after its "Merge <branch>:" prefix. Git's
 * own default subjects say nothing a branch name does not, so they give null.
 */
function headlineOf(subject: string | null): string | null {
  if (!subject) return null
  const s = subject.trim()
  if (!/^merge\b/i.test(s)) return s || null
  const colon = s.indexOf(": ")
  return colon === -1 ? null : s.slice(colon + 2).trim() || null
}

const LABEL_MAX = 48

/**
 * Merge subjects run long ("master page caching (s-maxage=600 ...), sitemap
 * index rules, ..."). The map and the story title take what comes before the
 * first bracket, at most 48 characters; the story body keeps the whole subject.
 */
function shortLabel(text: string): string {
  const bracket = text.indexOf("(")
  const cut = (bracket > 0 ? text.slice(0, bracket) : text).trim()
  if (cut.length <= LABEL_MAX) return cut
  const space = cut.lastIndexOf(" ", LABEL_MAX)
  return cut.slice(0, space > 16 ? space : LABEL_MAX).trimEnd() + "\u2026"
}

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

function duration(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000))
  if (min < 90) return plural(min, "minute", "minutes")
  const h = Math.round(min / 60)
  if (h < 48) return plural(h, "hour", "hours")
  return plural(Math.round(h / 24), "day", "days")
}

/** Something on this lane is waiting on the founder: shown under its name on the map. */
export function laneNote(lane: Lane, facts: RepoFacts[]): string | null {
  if (!lane.worktree) return null
  const f = facts.find((x) => x.repo === lane.repo)
  if (!f) return null
  const dirty = f.dirty.find((d) => d.worktree === lane.worktree)
  if (dirty) return plural(dirty.files, "uncommitted file", "uncommitted files")
  if (f.removable_worktrees.includes(lane.worktree)) return "merged, worktree can go"
  return null
}

export function laneStory(lane: Lane, facts: RepoFacts[], now: Date): LaneStoryData {
  const trunk = facts.find((f) => f.repo === lane.repo)?.trunk ?? "trunk"
  const short = lane.branch.split("/").filter(Boolean).at(-1) ?? lane.branch
  const fullHeadline = headlineOf(lane.merge_subject)
  const headline = fullHeadline ? shortLabel(fullHeadline) || null : null
  const ago = (ts: string) => age(daysSince(ts, now))
  const note = laneNote(lane, facts)
  const where = lane.worktree ? ` Its worktree is ${folderName(lane.worktree)}.` : ""

  let title: string
  let body: string
  if (lane.state === "merged" && lane.merged_at) {
    title = headline ? capitalise(headline) : `Merged ${lane.branch} into ${trunk}`
    const ran = duration(Date.parse(lane.merged_at) - Date.parse(lane.started_at))
    body = `${lane.branch} ran for ${ran} and merged into ${trunk} ${ago(lane.merged_at)}.${where}`
    if (fullHeadline && fullHeadline !== headline) body = `${capitalise(fullHeadline)}. ${body}`
  } else {
    const verb = lane.state === "idle" ? "Idle" : "Open"
    title = `${verb} on ${lane.branch}, last commit ${ago(lane.last_commit_at)}`
    body = `${plural(lane.ahead, "commit", "commits")} ahead of ${trunk}, started ${ago(lane.started_at)}.${where}`
    if (lane.state === "idle") body += " No commits or sessions here for two days or more: parked, or forgotten."
  }
  if (note) body += ` Waiting on you: ${note}.`

  const sources: SourceRef[] = [
    lane.state === "merged"
      ? { label: `merge ${lane.branch}`, href: null, quote: lane.merge_subject }
      : { label: `git · ${lane.branch}`, href: null, quote: `${plural(lane.ahead, "commit", "commits")} ahead of ${trunk}` },
  ]
  return { lane_id: lane.id, state: lane.state, short, label: headline ?? short, headline, title, body, note, sources }
}

// --- the briefing ------------------------------------------------------------

/** UI copy carries no em-dashes, and quotes are shown as copy: a spaced dash reads as a comma. */
export function noDash(text: string): string {
  return text.replace(/ [\u2014\u2013] /g, ", ").replace(/\s*\u2014\s*/g, ": ")
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v)
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null)

// Gmail thread ids are hex; anything else is not put into a URL at all.
const THREAD_ID = /^[0-9a-f]{6,32}$/i

export const gmailThreadUrl = (threadId: string): string | null =>
  THREAD_ID.test(threadId) ? `https://mail.google.com/mail/u/0/#all/${threadId}` : null

interface ThreadSummary {
  id: string
  subject: string | null
  from: string | null
  last_at: string | null
  /** The last message carries Gmail's SENT label: the founder had the last word. */
  last_sent: boolean
}

function messageSummary(m: Record<string, unknown>) {
  const labels = Array.isArray(m.labelIds) ? m.labelIds.filter((x): x is string => typeof x === "string") : []
  return { subject: str(m.subject), from: str(m.sender) ?? str(m.from), date: str(m.date), sent: labels.includes("SENT") }
}

/**
 * The threads a recorded Gmail read returned, read from the connector's JSON
 * (verified against real get_thread and search_threads output on 2026-10-27).
 * Only the output counts, never the call's input: the model chose the input,
 * and a get_thread on an id it invented must not make a thread look real.
 * Output that does not parse, or carries an error, returns nothing.
 */
export function gmailThreads(o: Pick<ObservationRow, "tool" | "output">): ThreadSummary[] {
  if (!o.tool.startsWith("gmail.")) return []
  const out = parseJson(o.output)
  if (!isRecord(out) || "error" in out) return []
  const summarise = (t: Record<string, unknown>): ThreadSummary | null => {
    const id = str(t.id) ?? str(t.threadId)
    if (!id) return null
    const messages = (Array.isArray(t.messages) ? t.messages : []).filter(isRecord).map(messageSummary)
    const first = messages[0]
    const last = messages.at(-1)
    return {
      id,
      subject: messages.find((m) => m.subject)?.subject ?? null,
      from: first?.from ?? null,
      last_at: [...messages].reverse().find((m) => m.date)?.date ?? null,
      last_sent: last?.sent ?? false,
    }
  }
  const list = o.tool === "gmail.search" ? (Array.isArray(out.threads) ? out.threads : []) : [out]
  return list.filter(isRecord).map(summarise).filter((t): t is ThreadSummary => t !== null)
}

function inputOf(o: ObservationRow): Record<string, unknown> {
  const v = parseJson(o.input)
  return isRecord(v) ? v : {}
}

/** The line of a numbered read_file output where the quote starts, or null. */
function lineOf(output: string, quote: string): number | null {
  const probe = quote.replace(/\s+/g, " ").trim().slice(0, 40)
  if (probe.length < 4) return null
  for (const raw of output.split("\n")) {
    const m = /^\s*(\d+)\t(.*)$/.exec(raw)
    if (m && m[2]!.replace(/\s+/g, " ").includes(probe)) return Number(m[1])
  }
  return null
}

const clipMark = (s: string, max = 36) => (s.length <= max ? s : s.slice(0, max - 1).trimEnd() + "…")

/**
 * A command named the way a person would: "git log", or the program and the
 * file it read ("grep · 039-launch-e2e.md"). Patterns and flags stay in the
 * full label.
 */
function commandMark(argv: string[]): string | null {
  const [program, sub] = argv
  if (!program) return null
  if (program === "git") return sub ? `git ${sub}` : "git"
  const file = [...argv.slice(1)].reverse().find((a) => !a.startsWith("-") && /[/.]\w/.test(a))
  return file ? `${program} · ${clipMark(folderName(file), 30)}` : program
}

const TOOL_LABEL: Record<string, string> = {
  lanes: "git · lane map",
  facts: "git · repo facts",
  "ga.series": "Google Analytics",
  "gmail.search": "Gmail search",
}

/**
 * A briefing's sources as the page shows them. Every label and link is made
 * from the recorded observation (its tool, its input, its output); the
 * model's quote is shown as a quote, never parsed for a URL. A Gmail link
 * names only a thread id the recorded output returned.
 */
export function sourceRefs(sources: ValidSource[], obs: Map<string, ObservationRow>): SourceRef[] {
  return sources.map((s): SourceRef => {
    const quote = s.quote ? noDash(s.quote) : null
    const o = obs.get(s.observation_id)
    const ref = (label: string, mark?: string, href: string | null = null): SourceRef => ({
      label,
      ...(mark && mark !== label ? { mark } : {}),
      href,
      quote,
      verified: s.verified,
    })
    if (!o) return ref("a read no longer kept")
    if (o.tool === "read_file") {
      const path = str(inputOf(o).path) ?? "file"
      const line = s.quote ? lineOf(o.output, s.quote) : null
      const at = line === null ? "" : `:${line}`
      return ref(`${path}${at}`, `${folderName(path)}${at}`)
    }
    if (o.tool === "exec") {
      const argv = inputOf(o).argv
      const args = Array.isArray(argv) ? argv.filter((a): a is string => typeof a === "string") : []
      const cmd = args.join(" ") || "command"
      return ref(cmd, commandMark(args) ?? clipMark(cmd))
    }
    if (o.tool === "gmail.thread" || o.tool === "gmail.message") {
      const t = gmailThreads({ tool: "gmail.thread", output: o.output })[0]
      const subject = t?.subject ? noDash(t.subject) : null
      return ref(subject ? `email · ${subject}` : "email thread", subject ? `email · ${clipMark(subject, 28)}` : undefined, t ? gmailThreadUrl(t.id) : null)
    }
    return ref(TOOL_LABEL[o.tool] ?? o.tool)
  })
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** Whether `text` names `subject` as a whole token (a branch, a worktree folder). */
function names(text: string, subject: string): boolean {
  return new RegExp(`(^|[^\\w/.-])${escapeRe(subject)}($|[^\\w/-])`, "i").test(text)
}

/**
 * What waits on the founder: git's facts first, since code checked them, then
 * the agent's items. An agent item that repeats a facts item (same kind,
 * naming the same branch or worktree) is dropped rather than shown twice.
 */
export function mergeWaiting(
  facts: WaitingItem[],
  agent: ValidBriefing["waiting_on_you"],
  obs: Map<string, ObservationRow>,
): WaitingItem[] {
  const fromAgent = agent
    .filter((a) => !facts.some((f) => f.kind === a.kind && f.subject && names(`${a.title} ${a.context}`, f.subject)))
    .map(
      (a, i): WaitingItem => ({
        key: `agent:${i}:${a.title}`,
        title: a.title,
        context: a.context,
        kind: a.kind,
        sources: sourceRefs(a.sources, obs),
        origin: "agent",
      }),
    )
  return [...facts, ...fromAgent]
}

/** A lane in the agent's words, keeping git's note when the agent has no waiting line. */
export function briefLaneStory(
  base: LaneStoryData,
  agent: ValidBriefing["lanes"][number],
  obs: Map<string, ObservationRow>,
): LaneStoryData {
  const headline = agent.headline.trim() || base.headline
  return {
    ...base,
    label: headline ?? base.label,
    headline,
    title: headline ? capitalise(headline) : base.title,
    body: agent.story.trim() || base.body,
    note: agent.waiting?.trim() || base.note,
    sources: agent.sources.length > 0 ? sourceRefs(agent.sources, obs) : base.sources,
  }
}

export interface InboxItem {
  thread_id: string
  /** Null when no recorded read returned this thread. */
  subject: string | null
  from: string | null
  age: string | null
  /** Days since the last message when someone other than the founder had the last word. */
  unanswered_days: number | null
  why: string
  href: string | null
  sources: SourceRef[]
}

// Mail no one can answer is never "unanswered".
const NO_REPLY = /\b(no-?reply|do-?not-?reply|notifications?|mailer-daemon)\b/i

/** "Chaaye Khana <hello@chaaye.pk>" reads as its name; a bare address stays an address. */
function senderName(from: string): string {
  const m = /^\s*"?([^"<]+?)"?\s*<[^>]+>\s*$/.exec(from)
  return m ? m[1]!.trim() : from.replace(/^<|>$/g, "")
}

/**
 * The briefing's inbox, with subject, sender and age read from the recorded
 * Gmail output (a full thread read preferred over a search listing) and the
 * link built from the recorded thread id.
 */
export function inboxItems(inbox: ValidBriefing["inbox"], obs: Map<string, ObservationRow>, now: Date): InboxItem[] {
  const threads = new Map<string, ThreadSummary>()
  const rows = [...obs.values()].sort((a, b) => Number(a.tool === "gmail.thread") - Number(b.tool === "gmail.thread"))
  // Search listings first, so a full thread read (which has dates) overwrites them.
  for (const o of rows) for (const t of gmailThreads(o)) threads.set(t.id, { ...threads.get(t.id), ...t })
  return inbox.map((item): InboxItem => {
    const t = threads.get(item.thread_id)
    const days = t?.last_at ? daysSince(t.last_at, now) : null
    const noReply = !t?.from || NO_REPLY.test(t.from)
    return {
      thread_id: item.thread_id,
      subject: t?.subject ? noDash(t.subject) : null,
      from: t?.from ? senderName(t.from) : null,
      age: days === null ? null : age(days),
      unanswered_days: t && days !== null && !t.last_sent && !noReply && days >= 1 ? Math.floor(days) : null,
      why: item.why,
      href: t ? gmailThreadUrl(t.id) : null,
      sources: sourceRefs(item.sources, obs),
    }
  })
}
