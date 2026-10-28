import type { ValidDig } from "@orbit/agent"
import type { FixPlace, OpenTarget } from "@orbit/agent/fix"
import type { HandoffRow, IssueRow, SightingRow } from "@orbit/db"
import { noDash } from "./no-dash.ts"
import type { SourceRef } from "./venture-view.ts"

/**
 * The words of an issue's panel that code writes: its History, the Fix sentence and
 * what a Fix did, and the line that explains Dig. Pure, so the panel says exactly what
 * the tables recorded and nothing the model wrote is mistaken for a fact about Orbit.
 */

export type HistoryKind = "seen" | "changed" | "dig" | "fix" | "resolved" | "reopened"

export interface HistoryLine {
  at: string
  text: string
  kind: HistoryKind
  /** The context a sighting carried, when it is worth showing under the line. */
  detail?: string
  /** What a sighting cited at the time. */
  sources?: SourceRef[]
  /** A dig line's index in the digs list, so the panel can expand its full text. */
  dig?: number
}

export type FixTarget = OpenTarget
export type { FixPlace }

const TARGET_NAME: Record<Exclude<FixTarget, "copy">, string> = { conduit: "Conduit", terminal: "Terminal" }

const STATUS_WORDS: Record<ValidDig["status"], string> = { open: "still open", looks_done: "looks done", unclear: "unclear" }

// Not node:path: the panel's client components import this file.
const folderName = (path: string) => path.replace(/\/+$/, "").split("/").at(-1) || path

function whereText(place: FixPlace): string {
  return place.kind === "new-worktree"
    ? `in a new worktree of ${place.repo}.`
    : place.kind === "main"
      ? `in ${place.repo}'s main checkout.`
      : place.kind === "worktree"
        ? `in the worktree ${place.worktree}.`
        : `in ${place.repo}. It is not a git repository, so there is no worktree.`
}

export const COPY_LINE = "Copy this command and run it in a terminal:"

/** Fix in a folder Claude Code has not been trusted in: open it there once first. */
export function trustFirstSentence(repo: string): string {
  return `Claude Code has not been trusted in ${repo} yet. This opens Claude Code there once so you can accept the trust dialog; then click Fix again.`
}

/** One sentence saying exactly where Fix opens Claude Code; for copy, the line above the command. */
export function fixSentence(target: FixTarget, place: FixPlace): string {
  if (target === "copy") return COPY_LINE
  return `Opens Claude Code in ${TARGET_NAME[target]}, ${whereText(place)}`
}

/**
 * The Fix section's sentence before a click. A copy target has no command yet (it
 * names the brief, which Fix writes), so it says what the command will open instead.
 */
export function fixPreviewSentence(target: FixTarget, place: FixPlace): string {
  if (place.trustFirst) return trustFirstSentence(place.repo)
  return target === "copy" ? `Shows a command that opens Claude Code ${whereText(place)}` : fixSentence(target, place)
}

/** What a Fix did, for the panel after a click and for History. */
export function fixOutcome(target: FixTarget, worktree: string | null, repoPath: string): string {
  const where = worktree ? `worktree ${worktree}` : `in ${folderName(repoPath)}`
  return target === "copy" ? `Command ready to copy, ${where}` : `Opened in ${TARGET_NAME[target]}, ${where}`
}

const DIG_LINE = "Dig checks the repo and your mail for the latest on this, with sources."

/** The never-dug line; the cost sentence waits for a median of real Dig runs. */
export function digIntro(medianCost: number | null): string {
  return medianCost === null ? DIG_LINE : `${DIG_LINE} About $${medianCost.toFixed(2)} a dig.`
}

/** The Dig section's line for a Dig run that failed, was partial, or timed out. */
export function digFailureLine(error: string): string {
  const reason = noDash(error).replace(/\s+/g, " ").trim().replace(/[.\s]+$/, "")
  return reason ? `The last Dig did not finish: ${reason}.` : "The last Dig did not finish."
}

/** A timeline date: "Oct 27, 9:05 AM", in the machine's zone, which is the founder's. */
export function shortWhen(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
}

/** How long ago, in the largest whole unit that reads naturally. */
export function agoText(iso: string, now: Date): string {
  const ms = now.getTime() - Date.parse(iso)
  if (!Number.isFinite(ms) || ms < 60_000) return "just now"
  const mins = Math.floor(ms / 60_000)
  if (mins < 60) return `${mins} min ago`
  const hours = Math.floor(mins / 60)
  if (hours < 48) return `${hours} h ago`
  return `${Math.floor(hours / 24)} days ago`
}

/** The middle value of three or more; null below three, where a median says little. */
export function median(values: number[]): number | null {
  if (values.length < 3) return null
  const s = [...values].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2
}

/**
 * The issue's timeline, newest first. Sightings are written only when the wording
 * changes or the issue reopens, so each one after the first is either a change (title
 * or context differs from the one before) or a reopen (nothing differs). Facts issues
 * say "Noticed": Orbit saw them on a page load or briefing, not when they happened.
 * Earlier resolutions are not stored; only the current one is shown.
 */
export function historyLines(
  issue: IssueRow,
  sightings: SightingRow[],
  digs: { at: string; valid: ValidDig }[],
  handoffs: HandoffRow[],
  refs: (raw: string) => SourceRef[] = () => [],
): HistoryLine[] {
  const lines: HistoryLine[] = []
  const oldestFirst = [...sightings].sort((a, b) => a.seen_at.localeCompare(b.seen_at))
  oldestFirst.forEach((s, i) => {
    const sources = refs(s.sources)
    const extra = sources.length > 0 ? { sources } : {}
    const prev = oldestFirst[i - 1]
    if (!prev) {
      const head = issue.origin === "facts" ? "Noticed" : "First seen"
      lines.push({ at: s.seen_at, kind: "seen", text: `${head}: ${s.title}`, detail: s.context, ...extra })
    } else if (prev.title !== s.title) {
      lines.push({ at: s.seen_at, kind: "changed", text: `Now: ${s.title}`, ...(prev.context !== s.context ? { detail: s.context } : {}), ...extra })
    } else if (prev.context !== s.context) {
      lines.push({ at: s.seen_at, kind: "changed", text: "The context changed", detail: s.context, ...extra })
    } else {
      lines.push({ at: s.seen_at, kind: "reopened", text: `Reopened: ${s.title}`, ...extra })
    }
  })
  digs.forEach((d, i) => {
    lines.push({ at: d.at, kind: "dig", text: `Dig: ${STATUS_WORDS[d.valid.status]}. ${d.valid.status_line.text}`.trim(), dig: i })
  })
  for (const h of handoffs) lines.push({ at: h.created_at, kind: "fix", text: fixOutcome(h.target, h.worktree, h.repo_path) })
  if (issue.resolved_at) lines.push({ at: issue.resolved_at, kind: "resolved", text: "Resolved" })
  // Newest first; a stable sort keeps same-instant lines in the order they were added.
  return lines.reverse().sort((a, b) => b.at.localeCompare(a.at))
}
