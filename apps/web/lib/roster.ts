/**
 * Words and shades for the Ventures roster. Every input is a ledger count or a
 * git fact; nothing here is judged by a model. Pure, so the page and the tests
 * read the same rules.
 */

export interface RosterStatusInput {
  track: boolean
  quiet: boolean
  days_since: number | null
  waiting: number
  open_worktrees: number
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`
}

/** A length of silence in the largest whole unit that reads naturally. */
function span(days: number): string {
  if (days < 14) return plural(Math.floor(days), "day")
  if (days < 60) return plural(Math.floor(days / 7), "week")
  if (days < 365) return plural(Math.floor(days / 30), "month")
  return plural(Math.floor(days / 365), "year")
}

/**
 * The short line on each row. What waits on the founder outranks how long a
 * venture has been quiet, because it is the thing they can act on; silence is
 * only named when nothing is open.
 */
export function rosterStatus(v: RosterStatusInput): string {
  if (!v.track) return "not tracked"
  const open: string[] = []
  if (v.waiting > 0) open.push(`${v.waiting} waiting`)
  if (v.open_worktrees > 0) open.push(plural(v.open_worktrees, "open worktree"))
  if (open.length) return open.join(" · ")
  const d = v.days_since
  if (d === null) return "never active"
  if (v.quiet) return `gone quiet ${span(d)}`
  if (d >= 14) return `${span(d)} silent`
  if (d < 1) return "active today"
  if (d < 2) return "active yesterday"
  return `active ${span(d)} ago`
}

function basename(folder: string): string {
  return folder.replace(/\/+$/, "").split("/").at(-1) ?? folder
}

/** `arlo, arlo-desktop, +6`: enough to recognise a venture without a wall of paths. */
export function folderLabel(folders: string[]): string {
  if (folders.length === 0) return "no folders"
  const names = folders.map(basename)
  const shown = names.slice(0, 2).join(", ")
  return names.length > 2 ? `${shown}, +${names.length - 2}` : shown
}

/** The faintest shade a fortnight with any activity gets, so one commit still shows. */
const MIN_LEVEL = 14

/**
 * Ribbon counts to shades 0..100 on one log scale shared by every row, so a
 * busy venture reads busier than a quiet one, while a single commit is still
 * visible next to a 300-commit fortnight. Linear would leave most cells blank.
 */
export function ribbonLevels(ribbons: number[][]): number[][] {
  const max = Math.max(0, ...ribbons.flat())
  if (max === 0) return ribbons.map((r) => r.map(() => 0))
  const top = Math.log1p(max)
  return ribbons.map((r) =>
    r.map((n) => (n <= 0 ? 0 : Math.max(MIN_LEVEL, Math.round((Math.log1p(n) / top) * 100))))
  )
}

interface Issue {
  path: PropertyKey[]
  message: string
  /** Zod nests the real reason under a record key or union issue. */
  issues?: Issue[]
}

function issueText(i: Issue): string {
  const inner = i.issues?.[0]
  const message = inner ? inner.message : i.message
  return i.path.length ? `${i.path.map(String).join(".")}: ${message}` : message
}

/**
 * ventures.yml failing to parse, as one line the founder can act on. Zod's own
 * message is a JSON dump of issues; the yaml parser's carries a code frame.
 */
export function venturesError(e: unknown): string {
  const issues = (e as { issues?: Issue[] }).issues
  const detail = Array.isArray(issues)
    ? issues.map(issueText).join("; ")
    : String((e as Error).message ?? e).split("\n")[0]
  return `ventures.yml has an error: ${detail}`
}

/**
 * Worktrees still carrying unmerged work: lanes on the map that have a
 * worktree and have not rejoined trunk. A merged lane's leftover folder is
 * housekeeping and shows on the venture page instead.
 */
export function openWorktrees(graph: { lanes: Array<{ worktree: string | null; state: string }> }): number {
  return new Set(graph.lanes.filter((l) => l.worktree && l.state !== "merged").map((l) => l.worktree)).size
}
