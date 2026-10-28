import { describe, expect, it } from "vitest"
import type { ValidDig } from "@orbit/agent"
import type { HandoffRow, IssueRow, SightingRow } from "@orbit/db"
import { digFailureLine, digIntro, fixOutcome, fixPreviewSentence, fixSentence, historyLines, median, trustFirstSentence } from "./issue-view.ts"

const issue = (over: Partial<IssueRow> = {}): IssueRow => ({
  id: "01ISSUE",
  venture_id: "app",
  origin: "agent",
  kind: "reply",
  title: "Reply to Sara",
  repo: "app",
  first_seen: "2026-10-20T09:00:00Z",
  last_seen: "2026-10-27T09:00:00Z",
  resolved_at: null,
  ...over,
})

const sighting = (seen_at: string, title: string, context: string, source = "brief:01RUN"): SightingRow => ({
  issue_id: "01ISSUE",
  seen_at,
  source,
  title,
  context,
  sources: "[]",
})

const dig = (status: ValidDig["status"], text: string): ValidDig => ({
  status,
  status_line: { text, sources: [] },
  latest: [],
  next_step: null,
})

const handoff = (over: Partial<HandoffRow> = {}): HandoffRow => ({
  id: "01HAND",
  issue_id: "01ISSUE",
  created_at: "2026-10-26T10:00:00Z",
  target: "conduit",
  repo_path: "/Users/me/ooozzy/app",
  worktree: "fix-reply-to-sara-abc123",
  brief_path: "/Users/me/.orbit/handoffs/01HAND.md",
  ...over,
})

describe("historyLines", () => {
  // Sightings come from the database newest first.
  const sightings = [
    sighting("2026-10-24T09:00:00Z", "Reply to Sara about pricing", "She asked again on Friday."),
    sighting("2026-10-22T09:00:00Z", "Reply to Sara", "She asked again on Friday."),
    sighting("2026-10-20T09:00:00Z", "Reply to Sara", "She asked about pricing."),
  ]

  it("orders newest first, with one changed line per wording change", () => {
    const lines = historyLines(issue(), sightings, [], [])
    expect(lines.map((l) => [l.at, l.kind])).toEqual([
      ["2026-10-24T09:00:00Z", "changed"],
      ["2026-10-22T09:00:00Z", "changed"],
      ["2026-10-20T09:00:00Z", "seen"],
    ])
    expect(lines[2]!.text).toBe("First seen: Reply to Sara")
    expect(lines[2]!.detail).toBe("She asked about pricing.")
    expect(lines[0]!.text).toBe("Now: Reply to Sara about pricing")
    expect(lines[1]!.text).toBe("The context changed")
    expect(lines[1]!.detail).toBe("She asked again on Friday.")
  })

  it("says noticed for a facts issue, since Orbit saw it, not when it happened", () => {
    const facts = issue({ id: "facts:app:app:push", origin: "facts", title: "3 commits unpushed" })
    const lines = historyLines(facts, [sighting("2026-10-20T09:00:00Z", "3 commits unpushed", "On main.", "facts")], [], [])
    expect(lines).toEqual([expect.objectContaining({ kind: "seen", text: "Noticed: 3 commits unpushed" })])
  })

  it("puts each dig in with its status and its place in the dig list", () => {
    const digs = [
      { at: "2026-10-25T12:00:00Z", valid: dig("looks_done", "Sara got her answer on Monday.") },
      { at: "2026-10-21T12:00:00Z", valid: dig("open", "Nobody has replied yet.") },
    ]
    const lines = historyLines(issue(), sightings.slice(2), digs, [])
    expect(lines.map((l) => l.kind)).toEqual(["dig", "dig", "seen"])
    expect(lines[0]).toMatchObject({ text: "Dig: looks done. Sara got her answer on Monday.", dig: 0 })
    expect(lines[1]).toMatchObject({ text: "Dig: still open. Nobody has replied yet.", dig: 1 })
  })

  it("names where each fix opened and its worktree", () => {
    const lines = historyLines(
      issue(),
      sightings.slice(2),
      [],
      [
        handoff({ created_at: "2026-10-27T10:00:00Z", target: "terminal", worktree: null }),
        handoff(),
        handoff({ created_at: "2026-10-23T10:00:00Z", target: "copy", worktree: "fix-x-000001" }),
      ],
    )
    expect(lines.filter((l) => l.kind === "fix").map((l) => l.text)).toEqual([
      "Opened in Terminal, in app",
      "Opened in Conduit, worktree fix-reply-to-sara-abc123",
      "Command ready to copy, worktree fix-x-000001",
    ])
  })

  it("shows a resolution, and a reopen as a sighting that changed nothing", () => {
    const reopened = [
      sighting("2026-10-26T09:00:00Z", "Reply to Sara", "She asked about pricing."),
      sighting("2026-10-20T09:00:00Z", "Reply to Sara", "She asked about pricing."),
    ]
    const lines = historyLines(issue({ resolved_at: "2026-10-27T09:00:00Z" }), reopened, [], [])
    expect(lines.map((l) => [l.kind, l.text])).toEqual([
      ["resolved", "Resolved"],
      ["reopened", "Reopened: Reply to Sara"],
      ["seen", "First seen: Reply to Sara"],
    ])
  })

  it("resolves a sighting's stored sources through the given reader", () => {
    const s = { ...sighting("2026-10-20T09:00:00Z", "Reply to Sara", "x"), sources: '[{"label":"git · app"}]' }
    const lines = historyLines(issue(), [s], [], [], (raw) => [{ label: raw, href: null, quote: null }])
    expect(lines[0]!.sources).toEqual([{ label: '[{"label":"git · app"}]', href: null, quote: null }])
  })
})

describe("fix copy", () => {
  it("says where the session will open", () => {
    expect(fixSentence("conduit", { kind: "new-worktree", repo: "presence" })).toBe(
      "Opens Claude Code in Conduit, in a new worktree of presence.",
    )
    expect(fixSentence("terminal", { kind: "main", repo: "presence" })).toBe("Opens Claude Code in Terminal, in presence's main checkout.")
    expect(fixSentence("conduit", { kind: "worktree", repo: "presence", worktree: "lane-a" })).toBe(
      "Opens Claude Code in Conduit, in the worktree lane-a.",
    )
    expect(fixSentence("copy", { kind: "new-worktree", repo: "presence" })).toBe("Copy this command and run it in a terminal:")
    expect(fixPreviewSentence("copy", { kind: "main", repo: "presence" })).toBe("Shows a command that opens Claude Code in presence's main checkout.")
    expect(fixPreviewSentence("terminal", { kind: "folder", repo: "notes" })).toBe(
      "Opens Claude Code in Terminal, in notes. It is not a git repository, so there is no worktree.",
    )
  })

  it("says Claude Code must be trusted first when Fix would open it there once", () => {
    const line = "Claude Code has not been trusted in api yet. This opens Claude Code there once so you can accept the trust dialog; then click Fix again."
    expect(trustFirstSentence("api")).toBe(line)
    for (const target of ["conduit", "terminal", "copy"] as const) {
      expect(fixPreviewSentence(target, { kind: "new-worktree", repo: "api", trustFirst: true })).toBe(line)
    }
  })

  it("says what happened after a click", () => {
    expect(fixOutcome("conduit", "fix-a-123456", "/x/app")).toBe("Opened in Conduit, worktree fix-a-123456")
    expect(fixOutcome("terminal", null, "/x/app")).toBe("Opened in Terminal, in app")
  })
})

describe("dig intro", () => {
  it("leaves the cost out until there are three dig runs", () => {
    const base = "Dig checks the repo and your mail for the latest on this, with sources."
    expect(digIntro(null)).toBe(base)
    expect(digIntro(0.3)).toBe(`${base} About $0.30 a dig.`)
  })

  it("takes the median of at least three costs", () => {
    expect(median([0.2, 0.5])).toBeNull()
    expect(median([0.5, 0.2, 0.3])).toBe(0.3)
    expect(median([0.1, 0.2, 0.3, 0.4])).toBeCloseTo(0.25)
  })
})

describe("dig failure line", () => {
  it("says the last Dig did not finish and why, as one sentence without em-dashes", () => {
    expect(digFailureLine("another agent run is in progress")).toBe("The last Dig did not finish: another agent run is in progress.")
    expect(digFailureLine("dig did not verify: no verified status line or paragraph.")).toBe(
      "The last Dig did not finish: dig did not verify: no verified status line or paragraph.",
    )
    expect(digFailureLine("timed out \u2014 after 600 s\n")).toBe("The last Dig did not finish: timed out, after 600 s.")
    expect(digFailureLine("")).toBe("The last Dig did not finish.")
  })
})
