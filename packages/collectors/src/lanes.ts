import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { basename } from "node:path"
import { rfc3339 } from "@orbit/db"

/**
 * Parallel lanes per venture, read from git alone (docs/04). A lane is one
 * branch from the commit it left trunk to the merge that brought it back, or
 * to now if it is still going. Read-only: nothing here writes the ledger, and
 * git is asked the same few questions per repo so a map redraws in well under
 * a second.
 */

export type LaneState = "merged" | "open" | "idle"

export interface Lane {
  id: string // `${repo}:${branch}`
  repo: string
  branch: string
  worktree: string | null
  started_at: string
  merged_at: string | null
  last_commit_at: string
  state: LaneState
  ahead: number
  merge_subject: string | null
}

export interface RepoFacts {
  repo: string
  trunk: string
  unpushed: number | null // null = no upstream
  dirty: Array<{ worktree: string; files: number }>
  removable_worktrees: string[] // branch already merged into trunk
}

export interface LaneGraph {
  window_start: string
  now: string
  trunk_label: string
  lanes: Lane[]
  facts: RepoFacts[]
}

const DAY_MS = 86_400_000
const MAX_BRANCHES_PER_REPO = 60
const MAX_LANES = 60
const MERGE_LOOKBACK_DAYS = 30
const MIN_WINDOW_DAYS = 3
const MAX_WINDOW_DAYS = 30
// A lane with no commit and no session activity for this long is parked, not
// in flight. Two days spans a weekend gap without calling Friday's work idle.
const IDLE_AFTER_MS = 2 * DAY_MS

const US = "\x1f"

// Same environment the git proxy will use: no system config, no pager, and no
// optional locks so a status read never fights a commit running in a worktree.
const GIT_ENV = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_PAGER: "cat", GIT_OPTIONAL_LOCKS: "0" }

function git(folder: string, args: string[]): string {
  return execFileSync("git", ["-C", folder, ...args], {
    encoding: "utf8",
    env: GIT_ENV,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  })
}

function tryGit(folder: string, args: string[]): string | null {
  try {
    return git(folder, args).trim()
  } catch {
    return null
  }
}

interface Worktree {
  path: string
  branch: string | null
}

/** The first entry is the main checkout; detached and bare entries have no branch. */
function listWorktrees(folder: string): Worktree[] {
  const out: Worktree[] = []
  for (const block of git(folder, ["worktree", "list", "--porcelain"]).split("\n\n")) {
    let path = ""
    let branch: string | null = null
    for (const line of block.split("\n")) {
      if (line.startsWith("worktree ")) path = line.slice("worktree ".length)
      else if (line.startsWith("branch refs/heads/")) branch = line.slice("branch refs/heads/".length)
    }
    if (path) out.push({ path, branch })
  }
  return out
}

function findTrunk(folder: string): string {
  const head = tryGit(folder, ["symbolic-ref", "--short", "HEAD"])
  if (head) return head
  return tryGit(folder, ["config", "init.defaultBranch"]) || "main"
}

interface Merge {
  sha: string
  at: string
  subject: string
  trunkParent: string
  laneParent: string
}

function trunkMerges(folder: string, trunk: string, now: Date): Merge[] {
  const since = new Date(now.getTime() - MERGE_LOOKBACK_DAYS * DAY_MS).toISOString()
  const stdout = git(folder, [
    "log", "--merges", "--first-parent", trunk, `--since=${since}`,
    `--format=%H${US}%cI${US}%s${US}%P`,
  ])
  const merges: Merge[] = []
  for (const line of stdout.split("\n")) {
    if (!line) continue
    const [sha, at, subject, parents] = line.split(US)
    const [trunkParent, laneParent] = (parents ?? "").split(" ")
    if (!sha || !at || !trunkParent || !laneParent) continue
    merges.push({ sha, at: rfc3339(new Date(at)), subject: subject ?? "", trunkParent, laneParent })
  }
  return merges
}

/** Branch name from a merge subject; the branch itself is usually gone by now. */
function branchFromSubject(subject: string): string | null {
  const quoted = /^Merge branch '([^']+)'/.exec(subject)
  if (quoted) return quoted[1]!
  const pullRequest = /^Merge pull request #\d+ from [^/\s]+\/(\S+)/.exec(subject)
  if (pullRequest) return pullRequest[1]!
  const bare = /^Merge (\S+)$/.exec(subject)
  return bare ? bare[1]! : null
}

/** Commit time of the fork point and of the lane tip, one git call each. */
function forkAndTipTimes(folder: string, trunkSide: string, laneTip: string): { started: string | null; tip: string } {
  const base = tryGit(folder, ["merge-base", trunkSide, laneTip])
  const times = git(folder, ["show", "-s", "--format=%cI", ...(base ? [base] : []), laneTip])
    .trim()
    .split("\n")
    .map((t) => rfc3339(new Date(t)))
  return base ? { started: times[0]!, tip: times[1]! } : { started: null, tip: times[0]! }
}

/**
 * Worktrees whose branch is already inside trunk, by ancestry rather than by
 * what the lane map drew: fast-forward merges, merges older than the lookback
 * and branches past the cap are all removable too. A branch that is an
 * ancestor of trunk because it never had a commit of its own (a fresh
 * worktree) is not; the branch reflog tells the two apart, since a fresh
 * branch only has its creation entry.
 */
function removableWorktrees(folder: string, trunk: string, worktrees: Worktree[]): string[] {
  const removable: string[] = []
  for (const w of worktrees.slice(1)) {
    if (!w.branch) continue
    const ref = `refs/heads/${w.branch}`
    if (w.branch === trunk || tryGit(folder, ["merge-base", "--is-ancestor", ref, trunk]) === null) continue
    const entries = tryGit(folder, ["reflog", "show", "--format=%gs", ref])
    const hadOwnCommits = entries
      ? entries.split("\n").some((e) => !e.startsWith("branch: Created"))
      : tryGit(folder, ["rev-parse", ref]) !== tryGit(folder, ["rev-parse", trunk])
    if (hadOwnCommits) removable.push(w.path)
  }
  return removable
}

function repoGraph(
  folder: string,
  now: Date,
  sessionActivity: Map<string, string> | undefined
): { lanes: Lane[]; facts: RepoFacts } | null {
  const repo = basename(folder)
  const trunk = findTrunk(folder)
  // A repo with no commits yet (or a detached main checkout with no default
  // branch) has no trunk to measure lanes against.
  if (tryGit(folder, ["rev-parse", "--verify", "--quiet", `refs/heads/${trunk}`]) === null) return null

  const worktrees = listWorktrees(folder)
  const worktreeOf = new Map<string, string>()
  for (const w of worktrees.slice(1)) if (w.branch) worktreeOf.set(w.branch, w.path)

  const liveBranches = new Map<string, string>() // name -> tip sha
  const refs = git(folder, [
    "for-each-ref", "--sort=-committerdate", `--count=${MAX_BRANCHES_PER_REPO}`, "refs/heads",
    `--format=%(refname)\t%(objectname)`,
  ])
  for (const line of refs.split("\n")) {
    const [ref, sha] = line.split("\t")
    if (!ref || !sha) continue
    const name = ref.slice("refs/heads/".length)
    if (name !== trunk) liveBranches.set(name, sha)
  }

  const lanes = new Map<string, Lane>()
  const mergedBranches = new Set<string>()

  for (const merge of trunkMerges(folder, trunk, now)) {
    const live = [...liveBranches].filter(([, sha]) => sha === merge.laneParent).map(([name]) => name)
    const parsed = branchFromSubject(merge.subject)
    const branch = (parsed && live.includes(parsed) ? parsed : live[0]) ?? parsed
    if (!branch || branch === trunk) continue
    const id = `${repo}:${branch}`
    // Newest merge first: a branch merged twice keeps its latest lane.
    if (lanes.has(id)) continue
    const { started, tip } = forkAndTipTimes(folder, merge.trunkParent, merge.laneParent)
    if (live.includes(branch)) mergedBranches.add(branch)
    lanes.set(id, {
      id,
      repo,
      branch,
      worktree: worktreeOf.get(branch) ?? null,
      started_at: started ?? tip,
      merged_at: merge.at,
      last_commit_at: tip,
      state: "merged",
      ahead: 0,
      merge_subject: merge.subject,
    })
  }

  for (const [branch, sha] of liveBranches) {
    const id = `${repo}:${branch}`
    if (mergedBranches.has(branch) || lanes.has(id)) continue
    // Nothing beyond trunk: a fresh branch or a fast-forwarded one. No work to draw.
    const ahead = Number(git(folder, ["rev-list", "--count", `${trunk}..${sha}`]).trim())
    if (ahead === 0) continue
    const { started, tip } = forkAndTipTimes(folder, trunk, sha)
    const worktree = worktreeOf.get(branch) ?? null
    const activity = (worktree && sessionActivity?.get(worktree)) || tip
    const lastActive = Math.max(new Date(tip).getTime(), new Date(activity).getTime())
    lanes.set(id, {
      id,
      repo,
      branch,
      worktree,
      started_at: started ?? tip,
      merged_at: null,
      last_commit_at: tip,
      state: now.getTime() - lastActive > IDLE_AFTER_MS ? "idle" : "open",
      ahead,
      merge_subject: null,
    })
  }

  const upstreamCount = tryGit(folder, ["rev-list", "--count", `${trunk}@{upstream}..${trunk}`])
  const dirty: RepoFacts["dirty"] = []
  for (const w of worktrees) {
    if (!existsSync(w.path)) continue
    // Worktrees live inside the main checkout; they are not its changes.
    const files = tryGit(w.path, ["status", "--porcelain", "--", ".", ":(exclude).claude/worktrees"])
    const count = files ? files.split("\n").length : 0
    if (count > 0) dirty.push({ worktree: w.path, files: count })
  }

  const all = [...lanes.values()]
  return {
    lanes: all,
    facts: {
      repo,
      trunk,
      unpushed: upstreamCount === null ? null : Number(upstreamCount),
      dirty,
      removable_worktrees: removableWorktrees(folder, trunk, worktrees),
    },
  }
}

function startOfDay(ms: number): number {
  return Math.floor(ms / DAY_MS) * DAY_MS
}

function lastActivity(lane: Lane): number {
  return Math.max(new Date(lane.merged_at ?? lane.last_commit_at).getTime(), new Date(lane.last_commit_at).getTime())
}

export function computeLanes(
  folders: string[],
  now: Date,
  opts: { sessionActivity?: Map<string, string> } = {}
): LaneGraph {
  const lanes: Lane[] = []
  const facts: RepoFacts[] = []
  for (const folder of folders) {
    try {
      const graph = repoGraph(folder, now, opts.sessionActivity)
      if (!graph) continue
      lanes.push(...graph.lanes)
      facts.push(graph.facts)
    } catch {
      // A repo that cannot be read (moved, locked, corrupt) leaves its lanes
      // off the map; it must not blank the other repos.
    }
  }

  lanes.sort((a, b) => lastActivity(b) - lastActivity(a))
  // Show about three lanes' worth of recent history: start at the day of the
  // third most recent lane, never tighter than 3 days or wider than 30.
  const anchor = lanes[Math.min(2, lanes.length - 1)]
  const newestStart = startOfDay(now.getTime() - MIN_WINDOW_DAYS * DAY_MS)
  const oldestStart = startOfDay(now.getTime() - MAX_WINDOW_DAYS * DAY_MS)
  const wanted = anchor ? startOfDay(lastActivity(anchor)) : newestStart
  const windowStart = Math.max(oldestStart, Math.min(newestStart, wanted))

  const shown = lanes.filter((l) => lastActivity(l) >= windowStart).slice(0, MAX_LANES)
  const trunks = new Set(facts.map((f) => f.trunk))
  return {
    window_start: rfc3339(new Date(windowStart)),
    now: rfc3339(now),
    trunk_label: trunks.size === 1 ? [...trunks][0]! : "trunk",
    lanes: shown,
    facts,
  }
}
