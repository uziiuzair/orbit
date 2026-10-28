import { describe, expect, it } from "vitest"
import type { RepoFacts } from "./lanes.ts"
import { agentItemShown, factsToWaiting, isFactsRepeat } from "./waiting.ts"

const facts = (over: Partial<RepoFacts> = {}): RepoFacts => ({
  repo: "presence",
  trunk: "feat/launch-e2e",
  unpushed: 0,
  dirty: [],
  removable_worktrees: [],
  ...over,
})

const EM_DASH = /\u2014/

const allText = (x: unknown): string => JSON.stringify(x)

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

  it("tags every facts item with its repo, and worktree items with the absolute path", () => {
    const items = factsToWaiting([
      facts({ unpushed: 2, dirty: [{ worktree: "/a/b/dirty-wt", files: 1 }], removable_worktrees: ["/a/b/old-wt"] }),
    ])
    expect(items.find((i) => i.kind === "push")).toMatchObject({ repo: "presence" })
    expect(items.find((i) => i.kind === "risk")).toMatchObject({ repo: "presence", worktree: "/a/b/dirty-wt" })
    expect(items.find((i) => i.kind === "decide")).toMatchObject({ repo: "presence", worktree: "/a/b/old-wt" })
  })
})

describe("isFactsRepeat", () => {
  const items = factsToWaiting([facts({ unpushed: 2, dirty: [{ worktree: "/a/wt-one", files: 1 }] })])

  it("matches the same kind naming the same subject", () => {
    expect(isFactsRepeat(items, { kind: "push", title: "Push feat/launch-e2e", context: "" })).toBe(true)
    expect(isFactsRepeat(items, { kind: "risk", title: "x", context: "work in wt-one is uncommitted" })).toBe(true)
  })

  it("does not match another kind or another subject", () => {
    expect(isFactsRepeat(items, { kind: "decide", title: "Push feat/launch-e2e", context: "" })).toBe(false)
    expect(isFactsRepeat(items, { kind: "push", title: "Push main", context: "" })).toBe(false)
  })
})

describe("agentItemShown", () => {
  it("hides a repeat of a facts item and a push item when git shows nothing unpushed", () => {
    const unpushed = factsToWaiting([facts({ unpushed: 2 })])
    const clean = factsToWaiting([facts({ unpushed: 0, dirty: [{ worktree: "/a/wt-one", files: 1 }] })])
    const push = { kind: "push", title: "Push the docs tag", context: "A tag is local." }
    expect(agentItemShown(unpushed, push)).toBe(true)
    expect(agentItemShown(clean, push)).toBe(false)
    expect(agentItemShown(clean, { kind: "risk", title: "x", context: "work in wt-one is uncommitted" })).toBe(false)
    expect(agentItemShown(clean, { kind: "reply", title: "Answer Sara", context: "" })).toBe(true)
  })
})
