import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, statSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { rfc3339 } from "@orbit/db"

/**
 * Parallel lanes per venture, read from git alone (docs/04). A lane is one
 * branch from the commit it left trunk to the merge that brought it back, or
 * to now if it is still going. Read-only: nothing here writes the ledger.
 *
 * Pages ask for lanes on every request and refresh every 30 s, so each repo's
 * answer is cached behind a fingerprint of its git state that costs only
 * stat calls to check. A repo whose fingerprint is unchanged spawns no git at
 * all; a changed one is recomputed with a handful of batched git calls.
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
// It also means no read here touches .git, so a read never changes the
// fingerprint it was cached under.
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

export interface Worktree {
  path: string
  branch: string | null
}

/**
 * The first entry is the main checkout; detached and bare entries have no branch.
 * `-z` keeps paths raw: without it, newer git quotes paths holding `"`, `\` or
 * non-ASCII characters.
 */
export function listWorktrees(folder: string): Worktree[] {
  const out: Worktree[] = []
  let path = ""
  let branch: string | null = null
  // Fields end in NUL and an empty field ends an entry.
  for (const field of git(folder, ["worktree", "list", "--porcelain", "-z"]).split("\0")) {
    if (field.startsWith("worktree ")) path = field.slice("worktree ".length)
    else if (field.startsWith("branch refs/heads/")) branch = field.slice("branch refs/heads/".length)
    else if (field === "") {
      if (path) out.push({ path, branch })
      path = ""
      branch = null
    }
  }
  return out
}

/**
 * Trunk is whatever the main checkout has checked out. `worktree list` already
 * said so for a main checkout; a folder that is itself a linked worktree, or a
 * detached main checkout, asks git directly.
 */
function findTrunk(folder: string, worktrees: Worktree[], isMainCheckout: boolean): string {
  if (isMainCheckout && worktrees[0]?.branch) return worktrees[0].branch
  const head = tryGit(folder, ["symbolic-ref", "--short", "HEAD"])
  if (head) return head
  return tryGit(folder, ["config", "init.defaultBranch"]) || "main"
}

interface Branch {
  name: string
  sha: string
  committed_at: string
  /** Commits on the branch that trunk does not have. */
  ahead: number
  /** Commits trunk has that its upstream does not; null without an upstream. */
  unpushed: number | null
}

/**
 * Every local branch, newest commit first, with its distance from trunk and
 * from its upstream: one for-each-ref instead of a rev-list per branch.
 * Returns null when trunk has no commit yet.
 */
function listBranches(folder: string, trunk: string): Branch[] | null {
  let stdout: string
  try {
    stdout = git(folder, [
      "for-each-ref", "--sort=-committerdate", "refs/heads",
      `--format=%(refname)%09%(objectname)%09%(committerdate:iso-strict)%09%(ahead-behind:refs/heads/${trunk})%09%(upstream)%09%(upstream:track,nobracket)`,
    ])
  } catch (e) {
    // ahead-behind names a commit that must exist: a repo with no commits
    // yet (or a detached main checkout with no default branch) has no trunk
    // to measure lanes against.
    if (tryGit(folder, ["rev-parse", "--verify", "--quiet", `refs/heads/${trunk}`]) === null) return null
    throw e
  }
  const branches: Branch[] = []
  for (const line of stdout.split("\n")) {
    const [ref, sha, at, aheadBehind, upstream, track] = line.split("\t")
    if (!ref || !sha || !at) continue
    // "gone" means the upstream is configured but its ref no longer exists,
    // which counts as no upstream.
    const unpushed = !upstream || track === "gone" ? null : Number(/ahead (\d+)/.exec(track ?? "")?.[1] ?? 0)
    branches.push({
      name: ref.slice("refs/heads/".length),
      sha,
      committed_at: rfc3339(new Date(at)),
      ahead: Number((aheadBehind ?? "0").split(" ")[0]),
      unpushed,
    })
  }
  return branches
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
    "log", "--merges", "--first-parent", `refs/heads/${trunk}`, `--since=${since}`,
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

/** Committer time of each commit, in one git call however many there are. */
function commitTimes(folder: string, shas: string[]): Map<string, string> {
  const times = new Map<string, string>()
  const unique = [...new Set(shas)]
  if (unique.length === 0) return times
  for (const line of git(folder, ["log", "--no-walk=unsorted", `--format=%H${US}%cI`, ...unique]).split("\n")) {
    const [sha, at] = line.split(US)
    if (sha && at) times.set(sha, rfc3339(new Date(at)))
  }
  return times
}

/**
 * Worktrees whose branch is already inside trunk, by ancestry rather than by
 * what the lane map drew: fast-forward merges, merges older than the lookback
 * and branches past the cap are all removable too. A branch that is an
 * ancestor of trunk because it never had a commit of its own (a fresh
 * worktree) is not; the branch reflog tells the two apart, since a fresh
 * branch only has its creation entry.
 */
function removableWorktrees(folder: string, trunk: Branch, branches: Map<string, Branch>, worktrees: Worktree[]): string[] {
  const removable: string[] = []
  for (const w of worktrees.slice(1)) {
    const branch = w.branch ? branches.get(w.branch) : undefined
    if (!branch || branch.name === trunk.name || branch.ahead !== 0) continue
    const entries = tryGit(folder, ["reflog", "show", "--format=%gs", `refs/heads/${branch.name}`])
    const hadOwnCommits = entries
      ? entries.split("\n").some((e) => !e.startsWith("branch: Created"))
      : branch.sha !== trunk.sha
    if (hadOwnCommits) removable.push(w.path)
  }
  return removable
}

/**
 * A lane as git describes it, before `now` and session activity decide its
 * state. `started_at` is null for a lane too old to be drawn whatever the
 * other repos hold (see `oldestDrawable`); its fork point is never looked up.
 */
type LaneFacts = Omit<Lane, "state" | "started_at"> & { started_at: string | null }

/** One repo's git answer, everything but dirty counts, valid for one fingerprint. */
interface RepoSnapshot {
  lanes: LaneFacts[]
  facts: Omit<RepoFacts, "dirty">
  worktrees: string[]
}

function startOfDay(ms: number): number {
  return Math.floor(ms / DAY_MS) * DAY_MS
}

function lastActivity(lane: Pick<Lane, "merged_at" | "last_commit_at">): number {
  return Math.max(new Date(lane.merged_at ?? lane.last_commit_at).getTime(), new Date(lane.last_commit_at).getTime())
}

/**
 * Show about three lanes' worth of recent history: start at the day of the
 * third most recent lane, never tighter than 3 days or wider than 30. `lanes`
 * must be sorted newest activity first.
 */
function windowStart(lanes: Array<Pick<Lane, "merged_at" | "last_commit_at">>, now: Date): number {
  const anchor = lanes[Math.min(2, lanes.length - 1)]
  const newestStart = startOfDay(now.getTime() - MIN_WINDOW_DAYS * DAY_MS)
  const oldestStart = startOfDay(now.getTime() - MAX_WINDOW_DAYS * DAY_MS)
  const wanted = anchor ? startOfDay(lastActivity(anchor)) : newestStart
  return Math.max(oldestStart, Math.min(newestStart, wanted))
}

/**
 * The earliest activity a lane from this repo can have and still be drawn.
 * Lanes from other repos only ever narrow the window: with three or more lanes
 * here, more lanes can only make the third most recent newer. So the window
 * this repo would get on its own is a floor for the combined one, and a lane
 * older than it needs no fork point. It still counts towards the anchor.
 */
function oldestDrawable(lanes: LaneFacts[], now: Date): number {
  const sorted = [...lanes].sort((a, b) => lastActivity(b) - lastActivity(a))
  return windowStart(sorted, now)
}

function repoSnapshot(folder: string, now: Date, isMainCheckout: boolean): RepoSnapshot | null {
  const repo = basename(folder)
  const worktrees = listWorktrees(folder)
  const trunkName = findTrunk(folder, worktrees, isMainCheckout)
  const all = listBranches(folder, trunkName)
  if (!all) return null
  const byName = new Map(all.map((b) => [b.name, b]))
  const trunk = byName.get(trunkName)
  if (!trunk) return null

  const worktreeOf = new Map<string, string>()
  for (const w of worktrees.slice(1)) if (w.branch) worktreeOf.set(w.branch, w.path)

  const liveBranches = new Map<string, Branch>()
  for (const b of all.slice(0, MAX_BRANCHES_PER_REPO)) if (b.name !== trunkName) liveBranches.set(b.name, b)

  const lanes = new Map<string, LaneFacts>()
  const mergedBranches = new Set<string>()
  // Lane id -> the two commits whose merge-base is where it left trunk.
  const forkOf = new Map<string, [string, string]>()

  const merges = trunkMerges(folder, trunkName, now)
  const tipTimes = commitTimes(folder, merges.map((m) => m.laneParent))
  for (const merge of merges) {
    const live = [...liveBranches.values()].filter((b) => b.sha === merge.laneParent).map((b) => b.name)
    const parsed = branchFromSubject(merge.subject)
    const branch = (parsed && live.includes(parsed) ? parsed : live[0]) ?? parsed
    if (!branch || branch === trunkName) continue
    const id = `${repo}:${branch}`
    // Newest merge first: a branch merged twice keeps its latest lane.
    if (lanes.has(id)) continue
    const tip = tipTimes.get(merge.laneParent)
    if (!tip) continue
    if (live.includes(branch)) mergedBranches.add(branch)
    forkOf.set(id, [merge.trunkParent, merge.laneParent])
    lanes.set(id, {
      id,
      repo,
      branch,
      worktree: worktreeOf.get(branch) ?? null,
      started_at: null,
      merged_at: merge.at,
      last_commit_at: tip,
      ahead: 0,
      merge_subject: merge.subject,
    })
  }

  for (const b of liveBranches.values()) {
    const id = `${repo}:${b.name}`
    if (mergedBranches.has(b.name) || lanes.has(id)) continue
    // Nothing beyond trunk: a fresh branch or a fast-forwarded one. No work to draw.
    if (b.ahead === 0) continue
    forkOf.set(id, [trunk.sha, b.sha])
    lanes.set(id, {
      id,
      repo,
      branch: b.name,
      worktree: worktreeOf.get(b.name) ?? null,
      started_at: null,
      merged_at: null,
      last_commit_at: b.committed_at,
      ahead: b.ahead,
      merge_subject: null,
    })
  }

  // Fork points only for lanes that can be drawn: one merge-base each, then
  // every fork time in a single call.
  const floor = oldestDrawable([...lanes.values()], now)
  const bases = new Map<string, string>()
  for (const lane of lanes.values()) {
    if (lastActivity(lane) < floor) continue
    const [trunkSide, laneTip] = forkOf.get(lane.id)!
    const base = tryGit(folder, ["merge-base", trunkSide, laneTip])
    if (base) bases.set(lane.id, base)
  }
  const forkTimes = commitTimes(folder, [...bases.values()])
  for (const lane of lanes.values()) {
    if (lastActivity(lane) < floor) continue
    const base = bases.get(lane.id)
    lane.started_at = (base && forkTimes.get(base)) || lane.last_commit_at
  }

  return {
    lanes: [...lanes.values()],
    facts: {
      repo,
      trunk: trunkName,
      unpushed: trunk.unpushed,
      removable_worktrees: removableWorktrees(folder, trunk, byName, worktrees),
    },
    worktrees: worktrees.map((w) => w.path),
  }
}

// --- fingerprints ------------------------------------------------------------

/**
 * ctime and size of each path, -1 for one that is missing. ctime rather than
 * mtime because nothing in userland can set it back: any write, rename into
 * a directory, or mode change moves it.
 */
function stamp(paths: string[]): Float64Array {
  const out = new Float64Array(paths.length * 2)
  for (let i = 0; i < paths.length; i++) {
    const s = statSync(paths[i]!, { throwIfNoEntry: false })
    out[2 * i] = s ? s.ctimeMs : -1
    out[2 * i + 1] = s ? s.size : -1
  }
  return out
}

function sameStamp(a: Float64Array, b: Float64Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

function walk(dir: string, out: string[]): void {
  out.push(dir)
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    const p = join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else out.push(p)
  }
}

/**
 * Everything a commit, merge, checkout, branch, push, fetch or worktree add
 * or remove writes in the shared .git: HEAD, the ref store (loose and
 * packed), the main index, config (upstreams), and each linked worktree's
 * HEAD and index. Plus the day, since the window and the merge lookback move
 * with it. Returns a string so a ref appearing or vanishing changes it too.
 */
function gitStateKey(gitDir: string, now: Date): string {
  const paths = [join(gitDir, "HEAD"), join(gitDir, "packed-refs"), join(gitDir, "index"), join(gitDir, "config")]
  walk(join(gitDir, "refs"), paths)
  const linked = join(gitDir, "worktrees")
  paths.push(linked)
  let names: string[] = []
  try {
    names = readdirSync(linked)
  } catch {
    // No linked worktrees.
  }
  for (const n of names.sort()) paths.push(join(linked, n, "HEAD"), join(linked, n, "index"))
  const s = stamp(paths)
  return `${Math.floor(now.getTime() / DAY_MS)}\n${paths.map((p, i) => `${p} ${s[2 * i]} ${s[2 * i + 1]}`).join("\n")}`
}

/**
 * A worktree's dirty count, valid while none of its paths change. The paths
 * are every tracked file (an edit in place), every directory holding one (a
 * file added, deleted or renamed, tracked or not) and each untracked entry
 * status reported. A brand-new file inside a folder that was already
 * untracked, or empty, is the one change this misses until something else
 * moves; the count would not change for the first case anyway.
 */
interface DirtyEntry {
  paths: string[]
  stamp: Float64Array
  files: number
}

function readDirty(path: string): DirtyEntry {
  const tracked = git(path, ["ls-files", "-z"]).split("\0").filter(Boolean)
  const dirs = new Set<string>([path])
  for (const f of tracked) {
    for (let d = dirname(f); d !== "." && d !== "/" && !dirs.has(join(path, d)); d = dirname(d)) dirs.add(join(path, d))
  }
  const trackedPaths = [...dirs, ...tracked.map((f) => join(path, f))]
  // Stamp before asking: a change racing the status call then shows up as a
  // changed stamp on the next read rather than being lost.
  const before = stamp(trackedPaths)
  // Worktrees live inside the main checkout; they are not its changes.
  const lines = git(path, ["status", "--porcelain", "--", ".", ":(exclude).claude/worktrees"]).split("\n").filter(Boolean)
  const untracked = lines.filter((l) => l.startsWith("?? ")).map((l) => join(path, l.slice(3).replace(/\/$/, "")))
  return {
    paths: [...trackedPaths, ...untracked],
    stamp: new Float64Array([...before, ...stamp(untracked)]),
    files: lines.length,
  }
}

interface CacheEntry {
  key: string
  snapshot: RepoSnapshot | null
  dirty: Map<string, DirtyEntry>
}

const cache = new Map<string, CacheEntry>()

/** The main checkout's .git directory, or null for a folder this cannot cache. */
function gitDirOf(folder: string): string | null {
  const dir = join(folder, ".git")
  return statSync(dir, { throwIfNoEntry: false })?.isDirectory() ? dir : null
}

function repoState(folder: string, now: Date): { snapshot: RepoSnapshot | null; dirty: RepoFacts["dirty"] } {
  const gitDir = gitDirOf(folder)
  // Fingerprint first, then read: a commit landing mid-read leaves a stale
  // key behind, which the next call recomputes instead of trusting.
  const key = gitDir ? gitStateKey(gitDir, now) : null
  let entry = gitDir ? cache.get(folder) : undefined
  if (!entry || entry.key !== key) {
    entry = { key: key ?? "", snapshot: repoSnapshot(folder, now, gitDir !== null), dirty: new Map() }
    if (gitDir) cache.set(folder, entry)
    else cache.delete(folder)
  }
  const dirty: RepoFacts["dirty"] = []
  for (const path of entry.snapshot?.worktrees ?? []) {
    if (!existsSync(path)) continue
    let d = entry.dirty.get(path)
    if (!d || !sameStamp(d.stamp, stamp(d.paths))) {
      d = readDirty(path)
      entry.dirty.set(path, d)
    }
    if (d.files > 0) dirty.push({ worktree: path, files: d.files })
  }
  return { snapshot: entry.snapshot, dirty }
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
      const { snapshot, dirty } = repoState(folder, now)
      if (!snapshot) continue
      // Fresh objects every call: the cached snapshot is never handed out.
      for (const l of snapshot.lanes) {
        let state: LaneState = "merged"
        if (l.merged_at === null) {
          const activity = (l.worktree && opts.sessionActivity?.get(l.worktree)) || l.last_commit_at
          const lastActive = Math.max(new Date(l.last_commit_at).getTime(), new Date(activity).getTime())
          state = now.getTime() - lastActive > IDLE_AFTER_MS ? "idle" : "open"
        }
        // A null start is a lane older than any window this repo allows, so it
        // is filtered out below and the placeholder is never shown.
        lanes.push({ ...l, started_at: l.started_at ?? l.last_commit_at, state })
      }
      const f = snapshot.facts
      facts.push({ repo: f.repo, trunk: f.trunk, unpushed: f.unpushed, dirty, removable_worktrees: [...f.removable_worktrees] })
    } catch {
      // A repo that cannot be read (moved, locked, corrupt) leaves its lanes
      // off the map; it must not blank the other repos.
      cache.delete(folder)
    }
  }

  lanes.sort((a, b) => lastActivity(b) - lastActivity(a))
  const start = windowStart(lanes, now)
  const shown = lanes.filter((l) => lastActivity(l) >= start).slice(0, MAX_LANES)
  const trunks = new Set(facts.map((f) => f.trunk))
  return {
    window_start: rfc3339(new Date(start)),
    now: rfc3339(now),
    trunk_label: trunks.size === 1 ? [...trunks][0]! : "trunk",
    lanes: shown,
    facts,
  }
}
