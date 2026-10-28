import { describe, expect, it } from "vitest"
import {
  getIssue,
  issueDigs,
  issueHandoffs,
  issueSightings,
  open,
  openAgentIssues,
  recordIssues,
  rfc3339,
  saveDig,
  saveHandoff,
  startAgentRun,
  type IssueInput,
} from "./index.ts"

const t = (n: number) => new Date(Date.UTC(2026, 9, 28, 9, n))

const push12: IssueInput = {
  id: "facts:orbit:push",
  origin: "facts",
  kind: "push",
  title: "12 commits unpushed",
  context: "orbit is 12 ahead of origin",
  repo: "orbit",
  sources: [],
}
const agentIssue = (id: string | null, title: string, context = "ctx"): IssueInput => ({
  id,
  origin: "agent",
  kind: "decide",
  title,
  context,
  repo: null,
  sources: [{ n: 1 }],
})

describe("issue tracking", () => {
  it("tracks an agent issue across three briefings: opens, rewords, resolves, reopens", () => {
    const db = open(":memory:")
    const base = { ventureId: "v", facts: null }
    const r1 = recordIssues(db, { ...base, now: t(1), source: "brief:r1", agent: [agentIssue(null, "Pick a pricing page")] })
    const id = r1.agent[0]!
    expect(id).toMatch(/^[0-9A-Z]{26}$/)
    expect(getIssue(db, id)).toMatchObject({ origin: "agent", first_seen: rfc3339(t(1)), resolved_at: null })

    // second briefing rewords it
    const r2 = recordIssues(db, { ...base, now: t(2), source: "brief:r2", agent: [agentIssue(id, "Choose pricing page layout")] })
    expect(r2.agent).toEqual([id])
    expect(getIssue(db, id)).toMatchObject({ title: "Choose pricing page layout", first_seen: rfc3339(t(1)), last_seen: rfc3339(t(2)) })
    expect(issueSightings(db, id).map((s) => [s.seen_at, s.source, s.title])).toEqual([
      [rfc3339(t(2)), "brief:r2", "Choose pricing page layout"],
      [rfc3339(t(1)), "brief:r1", "Pick a pricing page"],
    ])

    // third briefing omits it: resolved, no sighting
    recordIssues(db, { ...base, now: t(3), source: "brief:r3", agent: [] })
    expect(getIssue(db, id)!.resolved_at).toBe(rfc3339(t(3)))
    expect(issueSightings(db, id)).toHaveLength(2)
    expect(openAgentIssues(db, "v")).toHaveLength(0)

    // fourth briefing brings it back: reopens with a sighting even though text is unchanged
    recordIssues(db, { ...base, now: t(4), source: "brief:r4", agent: [agentIssue(id, "Choose pricing page layout")] })
    expect(getIssue(db, id)).toMatchObject({ resolved_at: null, last_seen: rfc3339(t(4)) })
    expect(issueSightings(db, id)).toHaveLength(3)
  })

  it("facts issues open, change, close and reopen by facts only; a briefing with agent null leaves agent issues alone", () => {
    const db = open(":memory:")
    const ag = recordIssues(db, { ventureId: "v", now: t(1), source: "brief:r1", facts: null, agent: [agentIssue(null, "A")] }).agent[0]!
    recordIssues(db, { ventureId: "v", now: t(2), source: "facts", facts: [push12], agent: null })
    expect(getIssue(db, "facts:orbit:push")).toMatchObject({ origin: "facts", resolved_at: null })

    const changed = { ...push12, title: "13 commits unpushed" }
    recordIssues(db, { ventureId: "v", now: t(3), source: "facts", facts: [changed], agent: null })
    expect(getIssue(db, "facts:orbit:push")!.title).toBe("13 commits unpushed")
    expect(issueSightings(db, "facts:orbit:push")).toHaveLength(2)

    recordIssues(db, { ventureId: "v", now: t(4), source: "facts", facts: [], agent: null })
    expect(getIssue(db, "facts:orbit:push")!.resolved_at).toBe(rfc3339(t(4)))
    expect(getIssue(db, ag)!.resolved_at).toBeNull()

    recordIssues(db, { ventureId: "v", now: t(5), source: "facts", facts: [changed], agent: null })
    expect(getIssue(db, "facts:orbit:push")!.resolved_at).toBeNull()
    expect(issueSightings(db, "facts:orbit:push")).toHaveLength(3)

    // a briefing with facts null leaves facts issues alone, and agent [] resolves only agent issues
    recordIssues(db, { ventureId: "v", now: t(6), source: "brief:r2", facts: null, agent: [] })
    expect(getIssue(db, "facts:orbit:push")!.resolved_at).toBeNull()
    expect(getIssue(db, ag)!.resolved_at).toBe(rfc3339(t(6)))
  })

  it("unchanged facts write nothing", () => {
    const db = open(":memory:")
    recordIssues(db, { ventureId: "v", now: t(1), source: "facts", facts: [push12], agent: null })
    recordIssues(db, { ventureId: "v", now: t(2), source: "facts", facts: [push12], agent: null })
    expect(issueSightings(db, "facts:orbit:push")).toHaveLength(1)
    expect(getIssue(db, "facts:orbit:push")!.last_seen).toBe(rfc3339(t(2)))
  })

  it("an agent input whose id is unknown to the table gets a new id rather than failing", () => {
    const db = open(":memory:")
    const r = recordIssues(db, { ventureId: "v", now: t(1), source: "brief:r1", facts: null, agent: [agentIssue("01INVENTED", "X")] })
    expect(r.agent[0]).not.toBe("01INVENTED")
    expect(getIssue(db, "01INVENTED")).toBeNull()
    expect(getIssue(db, r.agent[0]!)).not.toBeNull()
  })

  it("treats ids from another venture, or facts ids, as unknown for an agent input", () => {
    const db = open(":memory:")
    const other = recordIssues(db, { ventureId: "w", now: t(1), source: "brief:r1", facts: null, agent: [agentIssue(null, "Other")] }).agent[0]!
    recordIssues(db, { ventureId: "v", now: t(1), source: "facts", facts: [push12], agent: null })
    const r = recordIssues(db, { ventureId: "v", now: t(2), source: "brief:r2", facts: null, agent: [agentIssue(other, "Mine"), agentIssue("facts:orbit:push", "Sneaky")] })
    expect(r.agent[0]).not.toBe(other)
    expect(r.agent[1]).not.toBe("facts:orbit:push")
    expect(getIssue(db, other)).toMatchObject({ venture_id: "w", title: "Other" })
    expect(getIssue(db, "facts:orbit:push")!.title).toBe(push12.title)
  })

  it("a facts id owned by another venture is skipped, not thrown", () => {
    const db = open(":memory:")
    recordIssues(db, { ventureId: "w", now: t(1), source: "facts", facts: [push12], agent: null })
    const r = recordIssues(db, { ventureId: "v", now: t(2), source: "facts", facts: [{ ...push12, title: "mine" }], agent: null })
    expect(r.facts).toEqual(["facts:orbit:push"])
    expect(getIssue(db, "facts:orbit:push")).toMatchObject({ venture_id: "w", title: push12.title, last_seen: rfc3339(t(1)) })
    expect(issueSightings(db, "facts:orbit:push")).toHaveLength(1)
  })

  it("a facts input with a null id is skipped", () => {
    const db = open(":memory:")
    const r = recordIssues(db, { ventureId: "v", now: t(1), source: "facts", facts: [{ ...push12, id: null }, push12], agent: null })
    expect(r.facts).toEqual(["", "facts:orbit:push"])
    expect(getIssue(db, "facts:orbit:push")).not.toBeNull()
  })

  it("duplicate ids in one call are processed once and share an id", () => {
    const db = open(":memory:")
    const id = recordIssues(db, { ventureId: "v", now: t(1), source: "brief:r1", facts: null, agent: [agentIssue(null, "A")] }).agent[0]!
    const r = recordIssues(db, { ventureId: "v", now: t(2), source: "brief:r2", facts: null, agent: [agentIssue(id, "First"), agentIssue(id, "Second")] })
    expect(r.agent).toEqual([id, id])
    expect(getIssue(db, id)!.title).toBe("First")
    expect(issueSightings(db, id)).toHaveLength(2)
    const f = recordIssues(db, { ventureId: "v", now: t(3), source: "facts", facts: [push12, { ...push12, title: "dup" }], agent: null })
    expect(f.facts).toEqual(["facts:orbit:push", "facts:orbit:push"])
    expect(issueSightings(db, "facts:orbit:push")).toHaveLength(1)
  })

  it("openAgentIssues returns at most 20, newest first, never facts issues", () => {
    const db = open(":memory:")
    recordIssues(db, { ventureId: "v", now: t(0), source: "facts", facts: [push12], agent: null })
    const inputs = Array.from({ length: 25 }, (_, i) => agentIssue(null, `Issue ${i}`))
    const ids = recordIssues(db, { ventureId: "v", now: t(1), source: "brief:r1", facts: null, agent: inputs }).agent
    // make the last five the most recently seen
    for (const id of ids.slice(20)) db.prepare("UPDATE issue SET last_seen = ? WHERE id = ?").run(rfc3339(t(2)), id)
    const open20 = openAgentIssues(db, "v")
    expect(open20).toHaveLength(20)
    expect(open20.every((i) => i.origin === "agent")).toBe(true)
    expect(open20.slice(0, 5).map((i) => i.id).sort()).toEqual(ids.slice(20).sort())
    expect(openAgentIssues(db, "v", 3)).toHaveLength(3)
    expect(openAgentIssues(db, "other")).toHaveLength(0)
  })

  it("saves digs and handoffs newest first", () => {
    const db = open(":memory:")
    const id = recordIssues(db, { ventureId: "v", now: t(1), source: "brief:r1", facts: null, agent: [agentIssue(null, "A")] }).agent[0]!
    const run = startAgentRun(db, "v", "dig", "claude-cli")
    const d1 = saveDig(db, { issue_id: id, run_id: run, created_at: rfc3339(t(2)), valid_json: "{}", report: "one" })
    const d2 = saveDig(db, { issue_id: id, run_id: run, created_at: rfc3339(t(3)), valid_json: "{}", report: "two" })
    expect(issueDigs(db, id).map((d) => d.id)).toEqual([d2, d1])
    const h1 = saveHandoff(db, { issue_id: id, created_at: rfc3339(t(2)), target: "copy", repo_path: "/r", worktree: null, brief_path: "/b1" })
    const h2 = saveHandoff(db, { issue_id: id, created_at: rfc3339(t(3)), target: "terminal", repo_path: "/r", worktree: "fix-a", brief_path: "/b2" })
    expect(issueHandoffs(db, id).map((h) => h.id)).toEqual([h2, h1])
  })
})
