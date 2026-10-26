import { describe, expect, it } from "vitest"
import type { Lane, LaneGraph, RepoFacts } from "@orbit/collectors"
import { factsToWaiting, fallbackSentence, laneNote, laneStory, windowDays } from "./venture-view.ts"

const NOW = "2026-10-27T12:00:00Z"

const facts = (over: Partial<RepoFacts> = {}): RepoFacts => ({
  repo: "presence",
  trunk: "feat/launch-e2e",
  unpushed: 0,
  dirty: [],
  removable_worktrees: [],
  ...over,
})

const lane = (over: Partial<Lane> = {}): Lane => ({
  id: "presence:lane/m17-photos",
  repo: "presence",
  branch: "lane/m17-photos",
  worktree: null,
  started_at: "2026-10-25T09:00:00Z",
  merged_at: null,
  last_commit_at: "2026-10-27T09:00:00Z",
  state: "open",
  ahead: 4,
  merge_subject: null,
  ...over,
})

const graph = (lanes: Lane[], f: RepoFacts[] = [facts()], windowStart = "2026-10-24T00:00:00Z"): LaneGraph => ({
  window_start: windowStart,
  now: NOW,
  trunk_label: "feat/launch-e2e",
  lanes,
  facts: f,
})

const EM_DASH = /—/

function allText(x: unknown): string {
  return JSON.stringify(x)
}

describe("factsToWaiting", () => {
  it("asks for a push when trunk is ahead of its upstream", () => {
    const [item, ...rest] = factsToWaiting([facts({ unpushed: 249 })])
    expect(rest).toEqual([])
    expect(item).toMatchObject({
      kind: "push",
      title: "Push feat/launch-e2e",
      context: "249 commits are only on this Mac.",
      origin: "facts",
    })
    expect(item!.sources.length).toBeGreaterThan(0)
  })

  it("says one commit, not one commits", () => {
    expect(factsToWaiting([facts({ unpushed: 1 })])[0]!.context).toBe("1 commit is only on this Mac.")
  })

  it("flags a trunk with no upstream at all", () => {
    expect(factsToWaiting([facts({ unpushed: null })])[0]).toMatchObject({
      kind: "push",
      title: "feat/launch-e2e has no remote",
    })
  })

  it("asks before removing a merged worktree", () => {
    expect(factsToWaiting([facts({ removable_worktrees: ["x"] })])[0]).toMatchObject({
      kind: "decide",
      title: "Remove the merged worktree x?",
    })
    // Absolute paths are named by their folder, not the whole path.
    expect(factsToWaiting([facts({ removable_worktrees: ["/Users/me/presence/.claude/worktrees/x"] })])[0]!.title).toBe(
      "Remove the merged worktree x?",
    )
  })

  it("reports uncommitted files as a risk", () => {
    expect(factsToWaiting([facts({ dirty: [{ worktree: "x", files: 3 }] })])[0]).toMatchObject({
      kind: "risk",
      context: "3 uncommitted files in x",
    })
  })

  it("has nothing to say about a clean, pushed repo", () => {
    expect(factsToWaiting([facts()])).toEqual([])
  })

  it("names the repo when a venture has several, so two trunks do not read the same", () => {
    const items = factsToWaiting([facts({ repo: "web", trunk: "main", unpushed: 2 }), facts({ repo: "api", trunk: "main", unpushed: 5 })])
    expect(items.map((i) => i.title)).toEqual(["Push main in web", "Push main in api"])
    expect(new Set(items.map((i) => i.key)).size).toBe(2)
  })

  it("never writes an em-dash", () => {
    const items = factsToWaiting([
      facts({ unpushed: 3, dirty: [{ worktree: "/a/b", files: 1 }], removable_worktrees: ["/a/c"] }),
      facts({ repo: "other", unpushed: null }),
    ])
    expect(allText(items)).not.toMatch(EM_DASH)
  })
})

describe("fallbackSentence", () => {
  const waiting = factsToWaiting([facts({ unpushed: 249, dirty: [{ worktree: "x", files: 3 }] })])

  it("leads with what is waiting", () => {
    expect(fallbackSentence("Presence", graph([lane()]), waiting)).toEqual({
      before: "Presence has ",
      hot: "2 things waiting on you",
      after: ".",
    })
  })

  it("says one thing, not one things", () => {
    expect(fallbackSentence("Presence", graph([]), waiting.slice(0, 1)).hot).toBe("1 thing waiting on you")
  })

  it("names the quiet stretch when nothing moved and nothing waits", () => {
    expect(fallbackSentence("Presence", graph([]), [])).toEqual({
      before: "Nothing has moved on Presence in the last ",
      hot: "4 days",
      after: ".",
    })
  })

  it("counts lanes in flight when nothing waits", () => {
    const s = fallbackSentence("Presence", graph([lane(), lane({ id: "b", state: "merged", merged_at: NOW })]), [])
    expect(s).toEqual({ before: "Presence has ", hot: "1 lane in flight", after: ", and nothing waiting on you." })
  })

  it("counts landed lanes when nothing is open", () => {
    const s = fallbackSentence("Presence", graph([lane({ state: "merged", merged_at: NOW }), lane({ id: "b", state: "merged", merged_at: NOW })]), [])
    expect(s).toEqual({ before: "Presence landed ", hot: "2 lanes", after: " in the last 4 days, and nothing waits on you." })
  })

  it("never writes an em-dash", () => {
    const outs = [
      fallbackSentence("A", graph([lane()]), waiting),
      fallbackSentence("A", graph([]), []),
      fallbackSentence("A", graph([lane({ state: "idle" })]), []),
    ]
    expect(allText(outs)).not.toMatch(EM_DASH)
  })
})

describe("windowDays", () => {
  it("rounds the window to whole days and never says zero", () => {
    expect(windowDays(graph([]))).toBe(4)
    expect(windowDays(graph([], [], NOW))).toBe(1)
  })
})

describe("laneStory", () => {
  it("tells a merged lane by its merge subject, without the Merge prefix", () => {
    const s = laneStory(
      lane({ state: "merged", merged_at: "2026-10-26T10:00:00Z", merge_subject: "Merge lane/m17-photos: photos graded and sorted" }),
      [facts()],
      new Date(NOW),
    )
    expect(s.title).toBe("Photos graded and sorted")
    expect(s.short).toBe("m17-photos")
    expect(s.headline).toBe("photos graded and sorted")
    expect(s.body).toContain("merged into feat/launch-e2e")
  })

  it("titles a long merge subject by its first clause and keeps the rest in the body", () => {
    const subject =
      "Merge lane/master-m10: master page caching (s-maxage=600 on /p and /places), sitemap index rules, ODbL footer line, e2e spec 07"
    const s = laneStory(lane({ state: "merged", merged_at: "2026-10-26T10:00:00Z", merge_subject: subject }), [facts()], new Date(NOW))
    expect(s.headline).toBe("master page caching")
    expect(s.title).toBe("Master page caching")
    expect(s.body).toContain("sitemap index rules, ODbL footer line, e2e spec 07.")
  })

  it("has no headline when the merge subject is git's default", () => {
    const s = laneStory(
      lane({ state: "merged", merged_at: "2026-10-26T10:00:00Z", merge_subject: "Merge branch 'lane/m5' into feat/launch-e2e" }),
      [facts()],
      new Date(NOW),
    )
    expect(s.headline).toBeNull()
    expect(s.title).toBe("Merged lane/m17-photos into feat/launch-e2e")
  })

  it("falls back to the branch and its last commit for an open lane", () => {
    const s = laneStory(lane(), [facts()], new Date(NOW))
    expect(s.title).toBe("Open on lane/m17-photos, last commit 3h ago")
    expect(s.body).toContain("4 commits ahead of feat/launch-e2e")
  })

  it("never writes an em-dash", () => {
    const s = [laneStory(lane({ state: "idle", worktree: "/a/b" }), [facts()], new Date(NOW)), laneStory(lane({ ahead: 1 }), [], new Date(NOW))]
    expect(allText(s)).not.toMatch(EM_DASH)
  })
})

describe("laneNote", () => {
  it("carries uncommitted files in the lane's worktree", () => {
    const f = [facts({ dirty: [{ worktree: "/w/m17", files: 2 }] })]
    expect(laneNote(lane({ worktree: "/w/m17" }), f)).toBe("2 uncommitted files")
    expect(laneNote(lane({ worktree: null }), f)).toBeNull()
  })

  it("marks a merged worktree that can go", () => {
    const f = [facts({ removable_worktrees: ["/w/m17"] })]
    expect(laneNote(lane({ worktree: "/w/m17", state: "merged" }), f)).toBe("merged, worktree can go")
  })
})
