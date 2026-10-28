import { execFileSync } from "node:child_process"
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { computeLanes, listWorktrees } from "./lanes.ts"

// Every git call lanes.ts makes goes through execFileSync; wrapping it lets the
// cache tests count spawns per repo without changing what git does.
vi.mock("node:child_process", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:child_process")>()
  return { ...real, execFileSync: vi.fn(real.execFileSync) }
})
const spawned = vi.mocked(execFileSync)

/** Repos lanes.ts ran git in since the last reset, by the `-C` folder. */
function gitCallsIn(folder: string): number {
  return spawned.mock.calls.filter(([, args]) => Array.isArray(args) && args[0] === "-C" && args[1] === folder).length
}

const DAY = 86_400_000
const now = new Date()
const ago = (days: number) => new Date(now.getTime() - days * DAY).toISOString()

let root: string
let repo: string

function run(cwd: string, args: string[], when?: string): string {
  const date = when ? { GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } : {}
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: { ...process.env, ...date }, stdio: ["ignore", "pipe", "pipe"] }).trim()
}

const commit = (cwd: string, message: string, when?: string) => run(cwd, ["commit", "--allow-empty", "-q", "-m", message], when)

/** A repo on `main` with one trunk commit 20 days ago. */
function initRepo(name: string): string {
  const dir = join(root, name)
  execFileSync("git", ["init", "-q", "-b", "main", dir])
  run(dir, ["config", "user.name", "Test Founder"])
  run(dir, ["config", "user.email", "founder@test"])
  commit(dir, "root", ago(20))
  return dir
}

function worktree(name: string, branch: string): string {
  run(repo, ["worktree", "add", "-q", `.claude/worktrees/${name}`, "-b", branch])
  return join(repo, ".claude", "worktrees", name)
}

/** Branch off main, commit once per entry in `commitDays`, merge --no-ff `mergedDaysAgo`. */
function mergedLane(branch: string, commitDays: number[], mergedDaysAgo: number) {
  run(repo, ["checkout", "-q", "-b", branch])
  for (const d of commitDays) commit(repo, `work on ${branch}`, ago(d))
  run(repo, ["checkout", "-q", "main"])
  run(repo, ["merge", "--no-ff", "--no-edit", branch], ago(mergedDaysAgo))
}

beforeEach(() => {
  // realpath: git prints resolved worktree paths, and tmpdir is a symlink on macOS.
  root = realpathSync(mkdtempSync(join(tmpdir(), "orbit-lanes-")))
  repo = initRepo("demo")
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe("computeLanes", () => {
  it("merged lane: started at the merge-base, subject from the merge commit", () => {
    const base = run(repo, ["log", "-1", "--format=%cI"])
    mergedLane("feature-a", [3, 2], 1)
    const { lanes } = computeLanes([repo], now)
    expect(lanes).toHaveLength(1)
    expect(lanes[0]).toMatchObject({ id: "demo:feature-a", state: "merged", merge_subject: "Merge branch 'feature-a'", worktree: null })
    expect(new Date(lanes[0]!.started_at).getTime()).toBe(new Date(base).getTime())
  })

  it("open lane in a worktree", () => {
    const wt = worktree("x", "lane-x")
    commit(wt, "today")
    const { lanes } = computeLanes([repo], now)
    expect(lanes).toHaveLength(1)
    expect(lanes[0]).toMatchObject({ id: "demo:lane-x", state: "open", ahead: 1, merged_at: null })
    expect(lanes[0]!.worktree!.endsWith(".claude/worktrees/x")).toBe(true)
  })

  it("worktree paths with quotes and non-ASCII come back raw", () => {
    // Newer git quotes such paths in `worktree list --porcelain` unless -z is given.
    const wt = worktree(`q"é x`, "lane-q")
    const paths = listWorktrees(repo)
    expect(paths.map((w) => w.path)).toEqual([repo, wt])
    expect(paths[1]).toEqual({ path: wt, branch: "lane-q" })
  })

  it("idle lane, and open again with recent session activity", () => {
    const wt = worktree("x", "lane-x")
    commit(wt, "stale", ago(3))
    expect(computeLanes([repo], now).lanes[0]!.state).toBe("idle")
    const sessionActivity = new Map([[wt, ago(1 / 24)]])
    expect(computeLanes([repo], now, { sessionActivity }).lanes[0]!.state).toBe("open")
  })

  it("ids are unique across the main checkout and worktrees", () => {
    commit(worktree("a", "lane-a"), "a")
    commit(worktree("b", "lane-b"), "b")
    mergedLane("feature-a", [2], 1)
    const ids = computeLanes([repo], now).lanes.map((l) => l.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.sort()).toEqual(["demo:feature-a", "demo:lane-a", "demo:lane-b"])
  })

  it("window starts at the day of the third most recent lane, clamped to 3..30 days", () => {
    // Merged 1, 3, 5, 7, 9 days ago; the third most recent is 5 days ago.
    for (const [i, d] of [1, 3, 5, 7, 9].entries()) mergedLane(`f${i}`, [d + 0.5], d)
    const graph = computeLanes([repo], now)
    const expected = new Date(Math.floor((now.getTime() - 5 * DAY) / DAY) * DAY).toISOString().replace(".000Z", "Z")
    expect(graph.window_start).toBe(expected)
    expect(graph.lanes.map((l) => l.branch).sort()).toEqual(["f0", "f1", "f2"])
  })

  it("window is at least 3 days wide when the recent lanes are all today", () => {
    for (let i = 0; i < 3; i++) commit(worktree(`w${i}`, `lane-${i}`), "today")
    const graph = computeLanes([repo], now)
    const floor = new Date(Math.floor((now.getTime() - 3 * DAY) / DAY) * DAY).toISOString().replace(".000Z", "Z")
    expect(graph.window_start).toBe(floor)
  })

  it("is bounded to 60 lanes for a repo with 200 branches", () => {
    // One fast-import process instead of 200 commits, each with its own spawn.
    const stamp = Math.floor(now.getTime() / 1000)
    let script = ""
    for (let i = 0; i < 200; i++) {
      script += `commit refs/heads/b${i}\ncommitter T <t@x> ${stamp} +0000\ndata 2\nb\nfrom refs/heads/main\n\n`
    }
    execFileSync("git", ["-C", repo, "fast-import", "--quiet"], { input: script })
    expect(computeLanes([repo], now).lanes.length).toBeLessThanOrEqual(60)
  })

  it("empty and missing", () => {
    const empty = join(root, "empty")
    execFileSync("git", ["init", "-q", "-b", "main", empty])
    expect(computeLanes([], now)).toMatchObject({ lanes: [], facts: [] })
    expect(computeLanes([empty], now)).toMatchObject({ lanes: [], facts: [] })
    expect(computeLanes([join(root, "nope")], now)).toMatchObject({ lanes: [], facts: [] })
  })
})

describe("repo facts", () => {
  it("unpushed is null without an upstream, then counts local-only commits", () => {
    expect(computeLanes([repo], now).facts[0]).toMatchObject({ repo: "demo", trunk: "main", unpushed: null })
    const bare = join(root, "origin.git")
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare])
    run(repo, ["remote", "add", "origin", bare])
    run(repo, ["push", "-q", "-u", "origin", "main"])
    commit(repo, "local one")
    commit(repo, "local two")
    expect(computeLanes([repo], now).facts[0]!.unpushed).toBe(2)
  })

  it("dirty counts changes per worktree and ignores the worktree directory itself", () => {
    const wt = worktree("x", "lane-x")
    expect(computeLanes([repo], now).facts[0]!.dirty).toEqual([])
    mkdirSync(join(wt, "src"))
    writeFileSync(join(wt, "src", "new.txt"), "hi")
    expect(computeLanes([repo], now).facts[0]!.dirty).toEqual([{ worktree: wt, files: 1 }])
  })

  it("lists worktrees whose branch is already merged as removable", () => {
    const wt = worktree("x", "lane-x")
    commit(wt, "done", ago(2))
    run(repo, ["merge", "--no-ff", "--no-edit", "lane-x"], ago(1))
    const graph = computeLanes([repo], now)
    expect(graph.lanes[0]).toMatchObject({ id: "demo:lane-x", state: "merged", worktree: wt })
    expect(graph.facts[0]!.removable_worktrees).toEqual([wt])
  })

  it("lists a worktree fast-forwarded into trunk as removable", () => {
    const wt = worktree("x", "lane-x")
    commit(wt, "done")
    run(repo, ["merge", "--ff-only", "-q", "lane-x"])
    expect(computeLanes([repo], now).facts[0]!.removable_worktrees).toEqual([wt])
  })

  it("lists a worktree merged more than 30 days ago as removable", () => {
    const wt = worktree("x", "lane-x")
    commit(wt, "old", ago(41))
    run(repo, ["merge", "--no-ff", "--no-edit", "lane-x"], ago(40))
    const graph = computeLanes([repo], now)
    expect(graph.lanes).toEqual([])
    expect(graph.facts[0]!.removable_worktrees).toEqual([wt])
  })

  it("does not call a fresh worktree with no commits removable, even after trunk moves on", () => {
    worktree("x", "lane-x")
    commit(repo, "trunk moves")
    expect(computeLanes([repo], now).facts[0]!.removable_worktrees).toEqual([])
  })
})

describe("cache", () => {
  it("a second call with no git change is served without spawning git", () => {
    commit(worktree("x", "lane-x"), "today")
    mergedLane("feature-a", [2], 1)
    const first = computeLanes([repo], now)
    spawned.mockClear()
    const second = computeLanes([repo], now)
    expect(spawned).not.toHaveBeenCalled()
    expect(second).toEqual(first)
  })

  it("state and session activity are applied on every call, not cached", () => {
    const wt = worktree("x", "lane-x")
    commit(wt, "stale", ago(3))
    expect(computeLanes([repo], now).lanes[0]!.state).toBe("idle")
    spawned.mockClear()
    const sessionActivity = new Map([[wt, ago(1 / 24)]])
    expect(computeLanes([repo], now, { sessionActivity }).lanes[0]!.state).toBe("open")
    expect(spawned).not.toHaveBeenCalled()
  })

  it("a new commit invalidates", () => {
    const wt = worktree("x", "lane-x")
    commit(wt, "one")
    expect(computeLanes([repo], now).lanes[0]!.ahead).toBe(1)
    commit(wt, "two")
    expect(computeLanes([repo], now).lanes[0]!.ahead).toBe(2)
  })

  it("a new worktree invalidates", () => {
    run(repo, ["checkout", "-q", "-b", "lane-x"])
    commit(repo, "work")
    run(repo, ["checkout", "-q", "main"])
    expect(computeLanes([repo], now).lanes[0]!.worktree).toBeNull()
    run(repo, ["worktree", "add", "-q", ".claude/worktrees/x", "lane-x"])
    expect(computeLanes([repo], now).lanes[0]!.worktree).toBe(join(repo, ".claude", "worktrees", "x"))
  })

  it("a newly dirty file invalidates, in the main checkout and in a worktree", () => {
    const wt = worktree("x", "lane-x")
    expect(computeLanes([repo], now).facts[0]!.dirty).toEqual([])
    writeFileSync(join(repo, "new.txt"), "hi")
    expect(computeLanes([repo], now).facts[0]!.dirty).toEqual([{ worktree: repo, files: 1 }])
    writeFileSync(join(wt, "new.txt"), "hi")
    expect(computeLanes([repo], now).facts[0]!.dirty).toEqual([
      { worktree: repo, files: 1 },
      { worktree: wt, files: 1 },
    ])
  })

  it("a tracked file edited in place invalidates", () => {
    writeFileSync(join(repo, "a.txt"), "one\n")
    run(repo, ["add", "a.txt"])
    commit(repo, "add a")
    expect(computeLanes([repo], now).facts[0]!.dirty).toEqual([])
    appendFileSync(join(repo, "a.txt"), "two\n")
    expect(computeLanes([repo], now).facts[0]!.dirty).toEqual([{ worktree: repo, files: 1 }])
  })

  // Every change below is an empty commit or a ref move, so no tracked file
  // changes and the dirty fingerprint cannot mask a stale snapshot.
  it("a merge, a checkout and a worktree removal each show in the result", () => {
    const wt = worktree("x", "lane-x")
    commit(wt, "done", ago(1.5))
    expect(computeLanes([repo], now).lanes[0]).toMatchObject({ state: "open", merged_at: null })

    run(repo, ["merge", "--no-ff", "--no-edit", "lane-x"], ago(1))
    let graph = computeLanes([repo], now)
    expect(graph.lanes[0]).toMatchObject({ state: "merged", worktree: wt })
    expect(graph.lanes[0]!.merged_at).not.toBeNull()
    expect(graph.facts[0]!.removable_worktrees).toEqual([wt])

    run(repo, ["worktree", "remove", wt])
    graph = computeLanes([repo], now)
    expect(graph.lanes[0]!.worktree).toBeNull()
    expect(graph.facts[0]!.removable_worktrees).toEqual([])

    run(repo, ["checkout", "-q", "-b", "elsewhere"])
    expect(computeLanes([repo], now).facts[0]!.trunk).toBe("elsewhere")
  })

  it("a push and a later commit each move unpushed", () => {
    const bare = join(root, "origin.git")
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare])
    run(repo, ["remote", "add", "origin", bare])
    commit(repo, "local one")
    expect(computeLanes([repo], now).facts[0]!.unpushed).toBeNull()
    run(repo, ["push", "-q", "-u", "origin", "main"])
    expect(computeLanes([repo], now).facts[0]!.unpushed).toBe(0)
    commit(repo, "local two")
    expect(computeLanes([repo], now).facts[0]!.unpushed).toBe(1)
    run(repo, ["push", "-q"])
    expect(computeLanes([repo], now).facts[0]!.unpushed).toBe(0)
  })

  it("a deleted branch drops its lane", () => {
    run(repo, ["checkout", "-q", "-b", "lane-y"])
    commit(repo, "work")
    run(repo, ["checkout", "-q", "main"])
    expect(computeLanes([repo], now).lanes.map((l) => l.branch)).toEqual(["lane-y"])
    run(repo, ["branch", "-q", "-D", "lane-y"])
    expect(computeLanes([repo], now).lanes).toEqual([])
  })

  it("a change in one repo recomputes only that repo", () => {
    const other = initRepo("other")
    computeLanes([repo, other], now)
    commit(other, "moves")
    spawned.mockClear()
    computeLanes([repo, other], now)
    expect(gitCallsIn(repo)).toBe(0)
    expect(gitCallsIn(other)).toBeGreaterThan(0)
  })
})
