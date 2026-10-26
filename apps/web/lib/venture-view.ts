import { basename } from "node:path"
import type { Lane, LaneGraph, LaneState, RepoFacts } from "@orbit/collectors"
import { age, daysSince } from "./orbit-layout.ts"

/**
 * The venture page's words when there is no briefing to supply them. Pure and
 * code-only: every phrase here is read straight off git facts, so it can be
 * shown before the agent has run and can never claim more than git knows.
 * The agent's briefing (Task 18) replaces the sentence and adds to Waiting;
 * these stay as the floor beneath it.
 */

export interface SourceRef {
  label: string
  href: string | null
  quote: string | null
}

export interface WaitingItem {
  key: string
  title: string
  context: string
  kind: "decide" | "approve" | "push" | "reply" | "risk"
  sources: SourceRef[]
  origin: "facts" | "agent"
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
  /** The branch's last path segment, the lane's name on the map. */
  short: string
  /** A plain-language line for the map, or null when git has none. */
  headline: string | null
  title: string
  body: string
  /** Something waiting on this lane, in the time accent; null when nothing is. */
  note: string | null
  sources: SourceRef[]
}

const DAY_MS = 86_400_000

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

const folderName = (path: string) => basename(path) || path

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
      })
    } else if (f.unpushed > 0) {
      push.push({
        key: `${f.repo}:push`,
        title: `Push ${f.trunk}${inRepo(f)}`,
        context: `${plural(f.unpushed, "commit is", "commits are")} only on this Mac.`,
        kind: "push",
        sources: [gitSource(f, `${f.trunk} is ${plural(f.unpushed, "commit", "commits")} ahead of its upstream`)],
        origin: "facts",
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
      })
    }
  }
  // Unpushed work is the costliest to ignore, then work not yet committed,
  // then housekeeping.
  return [...push, ...risk, ...decide]
}

export function fallbackSentence(name: string, graph: LaneGraph, waiting: WaitingItem[]): Sentence {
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

const HEADLINE_MAX = 64

/**
 * Merge subjects run long ("master page caching (s-maxage=600 ...), sitemap
 * index rules, ..."). The map and the story title take the first clause; the
 * story body keeps the whole subject.
 */
function firstClause(text: string): string {
  if (text.length <= HEADLINE_MAX) return text
  const breaks = [", ", "; ", " (", ": ", " - "]
    .map((b) => text.indexOf(b, 16))
    .filter((i) => i !== -1 && i <= HEADLINE_MAX)
  if (breaks.length > 0) return text.slice(0, Math.min(...breaks))
  const space = text.lastIndexOf(" ", HEADLINE_MAX)
  return text.slice(0, space > 16 ? space : HEADLINE_MAX) + "\u2026"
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
  const headline = fullHeadline ? firstClause(fullHeadline) : null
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
  return { lane_id: lane.id, state: lane.state, short, headline, title, body, note, sources }
}
