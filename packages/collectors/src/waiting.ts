import type { RepoFacts } from "./lanes.ts"

/**
 * Git facts as the items that wait on the founder. Pure and code-only: every
 * phrase is read straight off git facts, so it can be shown before any agent
 * has run and can never claim more than git knows. The venture page and the
 * briefing run both build their facts items here.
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
  /** The repo a facts item belongs to. */
  repo?: string
  /** The absolute worktree path a dirty or removable item is about. */
  worktree?: string
  /** The issue this item is tracked as, for display; absent for an agent item from a brief older than tracking. */
  issueId?: string
}

/** A facts item's issue id, scoped to its venture so two ventures' repos never share one. */
export const factsIssueId = (ventureId: string, key: string): string => `facts:${ventureId}:${key}`

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

// Not node:path: web code imports this package into the browser.
const folderName = (path: string) => path.replace(/\/+$/, "").split("/").at(-1) || path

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
        repo: f.repo,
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
        repo: f.repo,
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
        repo: f.repo,
        worktree: d.worktree,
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
        repo: f.repo,
        worktree: w,
      })
    }
  }
  // Unpushed work is the costliest to ignore, then work not yet committed,
  // then housekeeping.
  return [...push, ...risk, ...decide]
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** Whether `text` names `subject` as a whole token (a branch, a worktree folder). */
function names(text: string, subject: string): boolean {
  return new RegExp(`(^|[^\\w/.-])${escapeRe(subject)}($|[^\\w/-])`, "i").test(text)
}

/**
 * Whether an agent item repeats a facts item: same kind, naming the same
 * branch or worktree.
 */
export function isFactsRepeat(facts: WaitingItem[], item: { kind: string; title: string; context: string }): boolean {
  return facts.some((f) => f.kind === item.kind && f.subject && names(`${item.title} ${item.context}`, f.subject))
}

/**
 * Whether an agent item is shown beside git's facts, and so tracked: not when it
 * repeats a facts item, and not a "push" item when git shows nothing unpushed
 * (the facts are fresh, the brief may be hours old). The venture page and the
 * briefing's issue recording both decide here, so a recorded issue is one the
 * page can show.
 */
export function agentItemShown(facts: WaitingItem[], item: { kind: string; title: string; context: string }): boolean {
  if (item.kind === "push" && !facts.some((f) => f.kind === "push")) return false
  return !isFactsRepeat(facts, item)
}
