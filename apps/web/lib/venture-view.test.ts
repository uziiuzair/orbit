import { describe, expect, it } from "vitest"
import type { Lane, LaneGraph, RepoFacts } from "@orbit/collectors"
import type { ObservationRow } from "@orbit/db"
import type { ValidBriefing, ValidSource } from "@orbit/agent"
import {
  briefLaneStory,
  factsToWaiting,
  fallbackSentence,
  inboxItems,
  laneNote,
  laneStory,
  mergeWaiting,
  sourceRefs,
  windowDays,
} from "./venture-view.ts"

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

const EM_DASH = /\u2014/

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

// --- the briefing ------------------------------------------------------------

const obsRow = (over: Partial<ObservationRow> & Pick<ObservationRow, "id" | "tool">): ObservationRow => ({
  run_id: "run1",
  seq: 1,
  input: "{}",
  output: "",
  output_hash: "h",
  created_at: NOW,
  ...over,
})

const THREAD_OUTPUT = JSON.stringify({
  id: "1a136e8bed3e794d",
  messageCount: 1,
  messages: [
    {
      date: "2026-10-23T10:00:00Z",
      id: "m1",
      labelIds: ["INBOX"],
      plaintextBody: "Can we add the winter menu? See https://evil.example/phish",
      sender: "Chaaye Khana <hello@chaaye.pk>",
      subject: "Can we add the winter menu?",
      threadId: "1a136e8bed3e794d",
    },
  ],
})

const obsMap = (rows: ObservationRow[]) => new Map(rows.map((r) => [r.id, r]))

const OBS = obsMap([
  obsRow({ id: "g1", tool: "gmail.thread", input: JSON.stringify({ threadId: "attacker-chosen" }), output: THREAD_OUTPUT }),
  obsRow({
    id: "r1",
    tool: "read_file",
    input: JSON.stringify({ path: "claude_docs/tasks/039-launch-e2e.md" }),
    output: "     1\t# Launch\n     2\t\n     3\t**Status**: Lane M16 complete, not deployed.\n",
  }),
  obsRow({ id: "e1", tool: "exec", input: JSON.stringify({ argv: ["git", "log", "-15", "--oneline"] }), output: "bb6d8d3 Merge lane/price-hyd: editor" }),
  obsRow({ id: "s1", tool: "gmail.search", output: '{"threads":[]}' }),
])

const src = (observation_id: string, quote: string, verified = true): ValidSource => ({ observation_id, quote, verified })

describe("sourceRefs", () => {
  it("links a Gmail thread only by the id its recorded output returned", () => {
    const [ref] = sourceRefs([src("g1", "Can we add the winter menu?")], OBS)
    expect(ref!.href).toBe("https://mail.google.com/mail/u/0/#all/1a136e8bed3e794d")
    expect(ref!.label).toContain("Can we add the winter menu?")
  })

  it("links a Gmail message read by its thread, not the message id", () => {
    const out = JSON.stringify({ id: "aaaaaaaaaaaa", threadId: "bbbbbbbbbbbb", subject: "Hello", sender: "x@y.z" })
    const [ref] = sourceRefs([src("m1", "Hello there")], obsMap([obsRow({ id: "m1", tool: "gmail.message", output: out })]))
    expect(ref!.href).toBe("https://mail.google.com/mail/u/0/#all/bbbbbbbbbbbb")
  })

  it("labels a file read path:line, with no link", () => {
    const [ref] = sourceRefs([src("r1", "Lane M16 complete, not deployed.")], OBS)
    expect(ref).toMatchObject({ label: "claude_docs/tasks/039-launch-e2e.md:3", href: null, verified: true })
    expect(ref!.mark).toBe("039-launch-e2e.md:3")
  })

  it("labels a command by its argv", () => {
    const [ref] = sourceRefs([src("e1", "Merge lane/price-hyd")], OBS)
    expect(ref).toMatchObject({ label: "git log -15 --oneline", mark: "git log", href: null })
  })

  it("never builds a link from model text, even a URL inside the quote", () => {
    const refs = sourceRefs([src("r1", "https://evil.example/x"), src("e1", "see https://evil.example/y"), src("s1", "https://evil.example/z")], OBS)
    expect(refs.every((r) => r.href === null)).toBe(true)
  })

  it("keeps unverified sources, marked as such", () => {
    const [ref] = sourceRefs([src("e1", "not in the output", false)], OBS)
    expect(ref!.verified).toBe(false)
  })

  it("says so when a cited read is no longer kept, rather than inventing a label", () => {
    const [ref] = sourceRefs([src("gone", "anything at all")], OBS)
    expect(ref).toMatchObject({ href: null, label: "a read no longer kept" })
  })

  it("shows quotes without em-dashes", () => {
    const [ref] = sourceRefs([src("e1", "a \u2014 b\u2014c")], OBS)
    expect(ref!.quote).not.toMatch(EM_DASH)
  })
})

describe("mergeWaiting", () => {
  const factItems = factsToWaiting([facts({ unpushed: 249, removable_worktrees: ["/w/m17-photos"] })])
  const agent = (over: Partial<ValidBriefing["waiting_on_you"][number]> = {}): ValidBriefing["waiting_on_you"][number] => ({
    title: "Approve the photo cleanup",
    context: "The cleanup ran on rehearsal only.",
    kind: "approve",
    sources: [src("r1", "Lane M16 complete, not deployed.")],
    ...over,
  })

  it("keeps the facts first, then the agent's items", () => {
    const merged = mergeWaiting(factItems, [agent()], OBS)
    expect(merged.map((m) => m.origin)).toEqual(["facts", "facts", "agent"])
    expect(merged[2]).toMatchObject({ title: "Approve the photo cleanup", kind: "approve" })
    expect(merged[2]!.sources[0]!.label).toBe("claude_docs/tasks/039-launch-e2e.md:3")
  })

  it("drops an agent item of the same kind naming the same branch as a facts item", () => {
    const merged = mergeWaiting(factItems, [agent({ kind: "push", title: "Push the launch branch", context: "feat/launch-e2e has never left this Mac." })], OBS)
    expect(merged.map((m) => m.origin)).toEqual(["facts", "facts"])
  })

  it("keeps an agent item of the same kind about something else", () => {
    const merged = mergeWaiting(factItems, [agent({ kind: "push", title: "Create a Cloudflare purge token", context: "Studio purge is a no-op." })], OBS)
    expect(merged).toHaveLength(3)
  })

  it("drops the agent's push items when git shows nothing unpushed", () => {
    const clean = factsToWaiting([facts({ unpushed: 0, removable_worktrees: ["/w/m17-photos"] })])
    expect(clean.some((f) => f.kind === "push")).toBe(false)
    const merged = mergeWaiting(clean, [agent({ kind: "push", title: "Push the launch branch", context: "Two commits are only on this Mac." }), agent()], OBS)
    expect(merged.map((m) => [m.origin, m.kind])).toEqual([["facts", "decide"], ["agent", "approve"]])
  })

  it("keeps the agent's push items while git shows unpushed commits", () => {
    const merged = mergeWaiting(factItems, [agent({ kind: "push", title: "Push the docs site", context: "The docs site has a local tag." })], OBS)
    expect(merged.map((m) => m.origin)).toEqual(["facts", "facts", "agent"])
  })

  it("keeps an agent item naming the branch under a different kind", () => {
    const merged = mergeWaiting(factItems, [agent({ kind: "decide", title: "Decide whether feat/launch-e2e ships", context: "" })], OBS)
    expect(merged).toHaveLength(3)
  })

  it("drops the agent's duplicate of a removable worktree", () => {
    const merged = mergeWaiting(factItems, [agent({ kind: "decide", title: "Remove m17-photos worktree", context: "merged already" })], OBS)
    expect(merged).toHaveLength(2)
  })

  it("gives every item a distinct key", () => {
    const merged = mergeWaiting(factItems, [agent(), agent()], OBS)
    expect(new Set(merged.map((m) => m.key)).size).toBe(merged.length)
  })
})

describe("laneLabel fallback", () => {
  const story = (subject: string | null, branch = "lane/m17-photos") =>
    laneStory(lane({ branch, state: "merged", merged_at: "2026-10-26T10:00:00Z", merge_subject: subject }), [facts()], new Date(NOW))

  it("is the descriptive part of the merge subject", () => {
    expect(story("Merge lane/m17-photos: photos graded and sorted").label).toBe("photos graded and sorted")
    expect(story("Merge branch 'lane/x': studio got fast").label).toBe("studio got fast")
  })

  it("stops at the first bracket", () => {
    expect(story("Merge lane/master-m1: Milega master catalog schema (11 tables, areas.geo)").label).toBe("Milega master catalog schema")
  })

  it("truncates at 48 characters", () => {
    const l = story("Merge lane/x: a very long subject that keeps going and going well past the limit").label
    expect(l.length).toBeLessThanOrEqual(49)
    expect(l.endsWith("…")).toBe(true)
  })

  it("is the branch name when git wrote the subject", () => {
    expect(story("Merge branch 'lane/m5' into feat/launch-e2e", "lane/m5").label).toBe("m5")
    expect(story("Merge lane/m5 into main", "lane/m5").label).toBe("m5")
    expect(story(null, "lane/m5").label).toBe("m5")
  })
})

describe("briefLaneStory", () => {
  it("takes the agent's headline, story and waiting line over the fallback", () => {
    const base = laneStory(lane({ worktree: "/w/m17" }), [facts({ dirty: [{ worktree: "/w/m17", files: 2 }] })], new Date(NOW))
    const s = briefLaneStory(
      base,
      { lane_id: base.lane_id, headline: "photos graded and sorted", story: "Every photo has a grade.", waiting: "prod cleanup waits for you", sources: [src("r1", "Lane M16 complete")] },
      OBS,
    )
    expect(s).toMatchObject({ label: "photos graded and sorted", headline: "photos graded and sorted", title: "Photos graded and sorted", body: "Every photo has a grade.", note: "prod cleanup waits for you", short: "m17-photos" })
    expect(s.sources[0]!.mark).toBe("039-launch-e2e.md:3")
  })

  it("keeps git's note when the agent has no waiting line", () => {
    const base = laneStory(lane({ worktree: "/w/m17" }), [facts({ dirty: [{ worktree: "/w/m17", files: 2 }] })], new Date(NOW))
    const s = briefLaneStory(base, { lane_id: base.lane_id, headline: "h", story: "s", sources: [] }, OBS)
    expect(s.note).toBe("2 uncommitted files")
  })
})

describe("inboxItems", () => {
  it("reads subject, sender and age from the recorded thread, and links it by code", () => {
    const [item] = inboxItems([{ thread_id: "1a136e8bed3e794d", why: "They want a winter menu.", sources: [src("g1", "winter menu")] }], OBS, new Date(NOW))
    expect(item).toMatchObject({
      subject: "Can we add the winter menu?",
      from: "Chaaye Khana",
      href: "https://mail.google.com/mail/u/0/#all/1a136e8bed3e794d",
      unanswered_days: 4,
      why: "They want a winter menu.",
    })
  })

  it("does not call a notification unanswered", () => {
    const out = JSON.stringify({ id: "t2", messages: [{ date: "2026-10-13T20:16:24Z", sender: "noreply@notifications.polar.sh", subject: "Update on your appeal", labelIds: ["INBOX"] }] })
    const obs = obsMap([obsRow({ id: "g2", tool: "gmail.thread", output: out })])
    const [item] = inboxItems([{ thread_id: "t2", why: "w", sources: [] }], obs, new Date(NOW))
    expect(item).toMatchObject({ unanswered_days: null, from: "noreply@notifications.polar.sh", age: "13 days ago" })
  })

  it("is not unanswered when the founder sent the last message", () => {
    const out = JSON.stringify({ id: "t3", messages: [{ date: "2026-10-20T00:00:00Z", sender: "a@b.c", subject: "s", labelIds: ["INBOX"] }, { date: "2026-10-21T00:00:00Z", sender: "me@x.y", labelIds: ["SENT"] }] })
    const obs = obsMap([obsRow({ id: "g3", tool: "gmail.thread", output: out })])
    expect(inboxItems([{ thread_id: "t3", why: "w", sources: [] }], obs, new Date(NOW))[0]!.unanswered_days).toBeNull()
  })

  it("has no link and no subject for a thread no recorded read returned", () => {
    const [item] = inboxItems([{ thread_id: "zzz", why: "w", sources: [] }], OBS, new Date(NOW))
    expect(item).toMatchObject({ href: null, subject: null })
  })
})

describe("fallbackSentence without a repo", () => {
  it("says there is no git repository to read, not that nothing moved", () => {
    const s = fallbackSentence("Arlo", graph([], []), [])
    const text = s.before + s.hot + s.after
    expect(text).toMatch(/no git repository/)
    expect(text).toMatch(/docs and email/)
    expect(text).not.toMatch(/Nothing has moved/)
  })
})
