import { execFileSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { finishAgentRun, getIssue, issueSightings, open, recordIssues, recordObservation, saveDig, setSyncState, startAgentRun, upsertSnapshots, type SnapshotInput } from "@orbit/db"
import { checkedAt, readGaProperties, readIssue, readOrbit, readVenturePage } from "./data.ts"

describe("a ventures.yml that does not parse", () => {
  let home: string
  const prev = process.env.ORBIT_HOME
  const error = expect.stringMatching(/^ventures\.yml has an error: .*venture ids are lowercase slugs/)

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "orbit-data-"))
    process.env.ORBIT_HOME = home
    writeFileSync(join(home, "ventures.yml"), "ventures:\n  Arlo:\n    folders: [~/ooozzy/arlo]\n")
  })

  afterEach(() => {
    if (prev === undefined) delete process.env.ORBIT_HOME
    else process.env.ORBIT_HOME = prev
    rmSync(home, { recursive: true, force: true })
  })

  it("readOrbit returns the error instead of throwing", () => {
    expect(readOrbit()).toEqual({ error })
  })

  it("readVenturePage returns the error instead of throwing", () => {
    expect(readVenturePage("arlo")).toEqual({ error })
  })

  it("a file that is not YAML at all is reported the same way", () => {
    writeFileSync(join(home, "ventures.yml"), "ventures: [unclosed\n")
    expect(readOrbit()).toEqual({ error: expect.stringMatching(/^ventures\.yml has an error: /) })
    expect(readVenturePage("arlo")).toEqual({ error: expect.stringMatching(/^ventures\.yml has an error: /) })
  })
})

describe("traffic and GA properties", () => {
  let home: string
  const prev = process.env.ORBIT_HOME
  const provenance = { endpoint: "test", property: "properties/1", fetched_at: "2026-10-27T00:00:00Z" }

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "orbit-data-"))
    process.env.ORBIT_HOME = home
    writeFileSync(
      join(home, "ventures.yml"),
      "ventures:\n  milega:\n    domains: [milega.pk]\n    ga_properties: [properties/1]\n  arlo:\n    folders: []\n"
    )
    const db = open()
    db.prepare("INSERT INTO venture (id, name, status) VALUES (?, ?, 'active')").run("milega", "Milega")
    db.prepare("INSERT INTO venture (id, name, status) VALUES (?, ?, 'active')").run("arlo", "Arlo")
    // Ten visitors a day for the week before, twenty this week, with a gap GA left out.
    const rows: SnapshotInput[] = []
    for (let d = 14; d <= 27; d++) {
      if (d === 25) continue
      const date = `2026-10-${d}`
      rows.push({
        venture_id: "milega", metric: "visitors_1d", captured_at: date, period_start: date, period_end: date,
        value_int: d >= 21 ? 20 : 10, source: "ga", source_kind: "provider_metric", provenance,
      })
    }
    rows.push({
      venture_id: "milega", metric: "top_pages_7d", captured_at: "2026-10-27", value_int: 120, source: "ga",
      source_kind: "provider_metric", provenance,
      value_text: JSON.stringify({ last7: 120, prev7: 70, change_pct: 71, top_pages: [{ path: "/c/", last7: 50, prev7: 20 }] }),
    })
    upsertSnapshots(db, rows)
    db.close()
  })

  afterEach(() => {
    if (prev === undefined) delete process.env.ORBIT_HOME
    else process.env.ORBIT_HOME = prev
    rmSync(home, { recursive: true, force: true })
  })

  it("reads 14 calendar days of visitors, missing days as 0, from the snapshots", () => {
    const page = readVenturePage("milega")
    if (!page || "error" in page) throw new Error("no page")
    expect(page.traffic!.end).toBe("2026-10-27")
    expect(page.traffic!.days.map((d) => d.users)).toEqual([10, 10, 10, 10, 10, 10, 10, 20, 20, 20, 20, 0, 20, 20])
    expect(page.traffic!.comparison).toMatchObject({ last7: 120, prev7: 70, change_pct: 71 })
    expect(page.traffic!.comparison.top_pages).toEqual([{ path: "/c/", last7: 50, prev7: 20 }])
  })

  it("has no traffic for a venture with no mapped property", () => {
    const page = readVenturePage("arlo")
    if (!page || "error" in page) throw new Error("no page")
    expect(page.traffic).toBeNull()
  })

  it("reads the property list in either shape, and null when there is none", () => {
    expect(readGaProperties()).toBeNull()
    const list = [{ id: "properties/1", name: "Milega", website: "https://milega.pk" }]
    writeFileSync(join(home, "ga-properties.json"), JSON.stringify({ fetched_at: "x", properties: list }))
    expect(readGaProperties()).toEqual(list)
    writeFileSync(join(home, "ga-properties.json"), JSON.stringify(list))
    expect(readGaProperties()).toEqual(list)
  })
})

describe("waiting items as issues", () => {
  let home: string
  const prev = process.env.ORBIT_HOME

  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), "orbit-data-")))
    process.env.ORBIT_HOME = join(home, "orbit")
    mkdirSync(join(home, "orbit"))
    // A repo with one commit and no remote: git's facts say "main has no remote".
    const repo = join(home, "app")
    mkdirSync(repo)
    const git = (args: string[]) =>
      execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { cwd: repo, stdio: "ignore" })
    git(["init", "-q", "-b", "main"])
    writeFileSync(join(repo, "README.md"), "hello\n")
    git(["add", "."])
    git(["commit", "-qm", "first"])
    writeFileSync(join(home, "orbit", "ventures.yml"), `ventures:\n  app:\n    folders: [${repo}]\n`)
    const db = open()
    db.prepare("INSERT INTO venture (id, name, status) VALUES (?, ?, 'active')").run("app", "App")
    db.close()
  })

  afterEach(() => {
    if (prev === undefined) delete process.env.ORBIT_HOME
    else process.env.ORBIT_HOME = prev
    rmSync(home, { recursive: true, force: true })
  })

  it("a venture page load records facts issues and returns items with issue ids", () => {
    const page = readVenturePage("app")
    if (!page || "error" in page) throw new Error("no page")
    expect(page.waiting).toEqual([expect.objectContaining({ kind: "push", origin: "facts", issueId: "facts:app:app:no-remote" })])

    const db = open()
    try {
      expect(getIssue(db, "facts:app:app:no-remote")).toMatchObject({ venture_id: "app", origin: "facts", repo: "app", resolved_at: null })
      expect(issueSightings(db, "facts:app:app:no-remote")).toEqual([expect.objectContaining({ source: "facts" })])
    } finally {
      db.close()
    }
    // A second load with nothing changed writes no new sighting.
    readVenturePage("app")
    const again = open()
    try {
      expect(issueSightings(again, "facts:app:app:no-remote")).toHaveLength(1)
    } finally {
      again.close()
    }
  })

  it("a page load whose issue write fails still renders, and says so once", () => {
    // A database the page cannot write to: the read still works, the record does not.
    const file = join(home, "orbit", "orbit.sqlite")
    chmodSync(file, 0o444)
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      const page = readVenturePage("app")
      if (!page || "error" in page) throw new Error("no page")
      // No issue was recorded, so the row carries no id and gets no Dig or Fix.
      expect(page.waiting).toEqual([expect.objectContaining({ kind: "push", origin: "facts" })])
      expect(page.waiting[0]!.issueId).toBeUndefined()
      expect(error).toHaveBeenCalledTimes(1)
      expect(String(error.mock.calls[0]![0])).toMatch(/^orbit: could not record waiting items for app: /)
    } finally {
      error.mockRestore()
      chmodSync(file, 0o644)
    }
  })

  it("readIssue says why the last Dig did not finish until a Dig lands or a later run succeeds", () => {
    readVenturePage("app")
    const id = "facts:app:app:no-remote"
    const db = open()
    // Each run a minute after the last, so their order never rests on a same-second tie.
    let minute = 0
    const digRun = (status: "ok" | "failed" | "partial", error?: string, issue = id) => {
      const run = startAgentRun(db, "app", "dig", "claude-cli")
      recordObservation(db, run, "issue", { issue }, "{}")
      finishAgentRun(db, run, { status, ...(error ? { error } : {}) })
      const at = new Date(Date.UTC(2026, 9, 28, 9, minute++)).toISOString().replace(/\.\d{3}Z$/, "Z")
      db.prepare("UPDATE agent_run SET started_at = ?, finished_at = ? WHERE id = ?").run(at, at, run)
      return run
    }
    try {
      expect(readIssue("app", id)!.digFailure).toBeNull()
      // A Dig older than the failed run does not hide it.
      saveDig(db, { issue_id: id, run_id: digRun("ok"), created_at: "2000-01-01T00:00:00Z", valid_json: "{}", report: "{}" })
      digRun("failed", "another agent run is in progress")
      expect(readIssue("app", id)!.digFailure).toMatchObject({ error: "another agent run is in progress" })
      // Another issue's failed Dig is not this one's.
      digRun("partial", "dig did not verify: nothing", "facts:app:other")
      expect(readIssue("app", id)!.digFailure).toMatchObject({ error: "another agent run is in progress" })
      // A Dig landing after the failure hides it.
      saveDig(db, { issue_id: id, run_id: digRun("ok"), created_at: "2999-01-01T00:00:00Z", valid_json: "{}", report: "{}" })
      expect(readIssue("app", id)!.digFailure).toBeNull()
    } finally {
      db.close()
    }
  })

  it("readIssue gives no folder's sentence while the founder has to pick a folder", () => {
    // A second repo, and an agent issue whose repo is unknown: Fix cannot choose.
    const second = join(home, "web")
    mkdirSync(second)
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: second, stdio: "ignore" })
    writeFileSync(join(home, "orbit", "ventures.yml"), `ventures:\n  app:\n    folders: [${join(home, "app")}, ${second}]\n`)
    const db = open()
    let id: string
    try {
      id = recordIssues(db, {
        ventureId: "app",
        now: new Date(),
        source: "brief:01RUN",
        facts: null,
        agent: [{ id: null, origin: "agent", kind: "decide", title: "Pick a name", context: "Two names.", repo: null, sources: [] }],
      }).agent[0]!
    } finally {
      db.close()
    }
    const view = readIssue("app", id)!
    expect(view.fixPlan.repo).toBeNull()
    expect(view.folders).toHaveLength(2)
    expect(view.fixPlan.sentence).toBe("")
    // Each folder still has its own sentence, for when it is picked.
    expect(Object.keys(view.fixPlan.sentences).sort()).toEqual([join(home, "app"), second].sort())
  })

  it("readIssue marks a Conduit fix in an untrusted folder as trust-first", () => {
    readVenturePage("app")
    const bin = join(home, "bin")
    mkdirSync(bin)
    writeFileSync(join(bin, "conduit"), "#!/bin/sh\n# conduit-cli-shim-v2\n")
    // HOME is the setup file's temp home; this ~/.claude.json trusts nothing.
    writeFileSync(join(process.env.HOME!, ".claude.json"), JSON.stringify({ projects: {} }))
    const path = process.env.PATH
    process.env.PATH = `${bin}:${path}`
    try {
      const view = readIssue("app", "facts:app:app:no-remote")!
      expect(view.fixPlan.target).toBe("conduit")
      expect(view.fixPlan.trustFirst).toEqual([join(home, "app")])
      expect(view.fixPlan.sentence).toMatch(/^Claude Code has not been trusted in app yet\./)
    } finally {
      process.env.PATH = path
      rmSync(join(process.env.HOME!, ".claude.json"))
    }
  })

  it("readIssue still opens the panel when the Fix preview throws, and says so once", () => {
    readVenturePage("app")
    // A config.json that does not parse makes previewFix throw.
    writeFileSync(join(home, "orbit", "config.json"), "{ not json")
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      const view = readIssue("app", "facts:app:app:no-remote")
      expect(view).toMatchObject({
        issue: { id: "facts:app:app:no-remote" },
        fixPlan: { target: "copy", repo: null, brief: null, sentence: expect.stringMatching(/^Orbit could not work out where Fix would open\./) },
      })
      expect(view!.folders).toEqual([join(home, "app")])
      expect(error).toHaveBeenCalledTimes(1)
      expect(String(error.mock.calls[0]![0])).toMatch(/^orbit: could not preview Fix for facts:app:app:no-remote: /)
    } finally {
      error.mockRestore()
    }
  })

  it("readIssue gives the issue with its history, and null for an unknown or another venture's issue", () => {
    readVenturePage("app")
    const db = open()
    try {
      db.prepare("INSERT INTO venture (id, name, status) VALUES (?, ?, 'active')").run("other", "Other")
      recordIssues(db, {
        ventureId: "other",
        now: new Date(),
        source: "brief:01RUN",
        facts: null,
        agent: [{ id: null, origin: "agent", kind: "reply", title: "Reply to Sara", context: "She asked.", repo: null, sources: [] }],
      })
    } finally {
      db.close()
    }
    const view = readIssue("app", "facts:app:app:no-remote")
    expect(view).toMatchObject({
      issue: { id: "facts:app:app:no-remote", origin: "facts" },
      context: "Nothing on it has left this Mac. A lost or wiped disk takes all of it.",
      history: [expect.objectContaining({ kind: "seen", text: "Noticed: main has no remote" })],
      digs: [],
      handoffs: [],
      fixPlan: { sentence: expect.stringMatching(/in app's main checkout\.$|^Copy this command/) },
    })
    expect(view!.sources).toEqual([expect.objectContaining({ label: "git · app" })])

    expect(readIssue("app", "facts:app:nope")).toBeNull()
    const theirs = open()
    const otherId = theirs.prepare("SELECT id FROM issue WHERE venture_id = 'other'").pluck().get() as string
    theirs.close()
    expect(readIssue("app", otherId)).toBeNull()
    writeFileSync(join(home, "orbit", "ventures.yml"), `ventures:\n  app:\n    folders: [${join(home, "app")}]\n  other:\n    folders: []\n`)
    expect(readIssue("other", otherId)).toMatchObject({ issue: { id: otherId }, history: [expect.objectContaining({ text: "First seen: Reply to Sara" })] })
  })
})

describe("checkedAt", () => {
  it("is the newest read of the venture's own repos, and null for none", () => {
    const db = open(":memory:")
    const home = process.env.HOME!
    const row = (folder: string, at: string) =>
      setSyncState(db, { source: `git://~${folder.slice(home.length)}`, cursor: null, last_run_at: at, last_status: "ok", last_error: null })
    row(join(home, "a"), "2026-11-01T19:50:00Z")
    row(join(home, "b"), "2026-11-01T19:52:00Z")
    row(join(home, "other"), "2026-11-01T19:59:00Z")
    expect(checkedAt(db, [join(home, "a"), join(home, "b")])).toBe("2026-11-01T19:52:00Z")
    expect(checkedAt(db, [join(home, "never")])).toBeNull()
    expect(checkedAt(db, [])).toBeNull()
  })
})
