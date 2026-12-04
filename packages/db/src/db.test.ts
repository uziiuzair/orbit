import { describe, expect, it } from "vitest"
import Database from "better-sqlite3"
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { attribute, getSyncState, ingestEvents, migrate, open, orbitData, recordObservation, setSyncState, startAgentRun, syncVentures, unattributedEvents } from "./index.ts"

const commit = (ref: string, ts: string, subject = "/r/arlo") => ({
  source: "git://~/r/arlo",
  source_ref: ref,
  type: "git.commit",
  ts,
  subject,
  title: `commit ${ref}`,
  payload: { ref },
})

describe("db", () => {
  it("applies every migration once", () => {
    const db = open(":memory:")
    expect(migrate(db)).toEqual([])
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view')").pluck().all()
    for (const t of ["venture", "venture_source", "metric_snapshot", "venture_latest", "events", "event_ventures", "sync_state", "agent_session", "brief", "run"]) {
      expect(tables).toContain(t)
    }
  })

  it("004 keeps agent runs and their observations, and accepts the dig trigger", () => {
    const migrations = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations")
    const tmp = mkdtempSync(join(tmpdir(), "orbit-mig-"))
    try {
      for (const f of readdirSync(migrations).filter((f) => !f.startsWith("004"))) cpSync(join(migrations, f), join(tmp, f))
      const db = new Database(join(tmp, "t.sqlite"))
      db.pragma("foreign_keys = ON")
      migrate(db, tmp)
      const run = startAgentRun(db, "presence", "manual", "claude-cli")
      recordObservation(db, run, "t", { q: 1 }, "x")
      recordObservation(db, run, "t", { q: 2 }, "y")
      expect(migrate(db)).toEqual(["004_issues.sql"])
      expect(db.prepare("SELECT COUNT(*) FROM agent_run").pluck().get()).toBe(1)
      expect(db.prepare("SELECT COUNT(*) FROM observation").pluck().get()).toBe(2)
      expect(db.pragma("foreign_key_check")).toEqual([])
      expect(() => startAgentRun(db, "presence", "dig", "claude-cli")).not.toThrow()
      expect(() =>
        db.prepare("INSERT INTO agent_run (id, venture_id, trigger, started_at, status, provider) VALUES ('x','p','bogus','t','running','c')").run()
      ).toThrow(/CHECK/)
      const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all()
      for (const t of ["issue", "issue_sighting", "dig", "handoff"]) expect(tables).toContain(t)
      db.close()
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("005 clears git cursors so every author's history is read once, and leaves other sources alone", () => {
    const migrations = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations")
    const tmp = mkdtempSync(join(tmpdir(), "orbit-mig-"))
    try {
      for (const f of readdirSync(migrations).filter((f) => !f.startsWith("005"))) cpSync(join(migrations, f), join(tmp, f))
      const db = new Database(join(tmp, "t.sqlite"))
      migrate(db, tmp)
      setSyncState(db, { source: "git://~/ooozzy/arlo", cursor: "2026-10-30T16:50:57Z", last_run_at: "t", last_status: "ok", last_error: null })
      setSyncState(db, { source: "ga://123", cursor: "c", last_run_at: "t", last_status: "ok", last_error: null })
      cpSync(join(migrations, "005_git_all_authors.sql"), join(tmp, "005_git_all_authors.sql"))
      expect(migrate(db, tmp)).toEqual(["005_git_all_authors.sql"])
      expect(getSyncState(db, "git://~/ooozzy/arlo")?.cursor).toBeNull()
      expect(getSyncState(db, "git://~/ooozzy/arlo")?.last_run_at).toBe("t")
      expect(getSyncState(db, "ga://123")?.cursor).toBe("c")
      db.close()
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("ingest is idempotent and only updates on payload change", () => {
    const db = open(":memory:")
    expect(ingestEvents(db, [commit("a", "2026-10-01T00:00:00Z")])).toEqual({ inserted: 1, updated: 0 })
    expect(ingestEvents(db, [commit("a", "2026-10-01T00:00:00Z")])).toEqual({ inserted: 0, updated: 0 })
    const changed = { ...commit("a", "2026-10-01T00:00:00Z"), payload: { ref: "a", v: 2 } }
    expect(ingestEvents(db, [changed])).toEqual({ inserted: 0, updated: 1 })
    expect(db.prepare("SELECT COUNT(*) FROM events").pluck().get()).toBe(1)
  })

  it("keeps FTS in step with the ledger", () => {
    const db = open(":memory:")
    ingestEvents(db, [{ ...commit("a", "2026-10-01T00:00:00Z"), title: "wire the orbit dashboard" }])
    const hit = db.prepare("SELECT COUNT(*) FROM events_fts WHERE events_fts MATCH 'orbit'").pluck().get()
    expect(hit).toBe(1)
  })

  it("supersedes attributions instead of deleting them", () => {
    const db = open(":memory:")
    syncVentures(db, [{ id: "arlo", name: "Arlo", status: "active", folders: ["/r/arlo"] }])
    ingestEvents(db, [commit("a", "2026-10-01T00:00:00Z")])
    const [e] = unattributedEvents(db)
    attribute(db, { event_id: e!.event_id, venture_id: "unknown", confidence: 0, method: "rule:none", rule_id: null }, new Date("2026-10-01T01:00:00Z"))
    expect(unattributedEvents(db)).toHaveLength(0)
    attribute(db, { event_id: e!.event_id, venture_id: "arlo", confidence: 1, method: "manual", rule_id: null }, new Date("2026-10-01T02:00:00Z"))
    const rows = db.prepare("SELECT venture_id, superseded_by FROM event_ventures ORDER BY decided_at").all()
    expect(rows).toEqual([
      { venture_id: "unknown", superseded_by: "2026-10-01T02:00:00Z" },
      { venture_id: "arlo", superseded_by: null },
    ])
  })

  it("orbitData reports recency, windows and shared-day edges", () => {
    const db = open(":memory:")
    syncVentures(db, [
      { id: "arlo", name: "Arlo", status: "active", folders: [] },
      { id: "presence", name: "Presence", status: "active", folders: [] },
      { id: "dusty", name: "Dusty", status: "active", folders: [] },
    ])
    const days = ["2026-10-20", "2026-10-21", "2026-10-22"]
    ingestEvents(db, [
      ...days.map((d, i) => commit(`a${i}`, `${d}T10:00:00Z`)),
      ...days.map((d, i) => ({ ...commit(`p${i}`, `${d}T12:00:00Z`), source: "git://~/r/presence" })),
    ])
    for (const e of unattributedEvents(db)) {
      const v = e.source.endsWith("presence") ? "presence" : "arlo"
      attribute(db, { event_id: e.event_id, venture_id: v, confidence: 1, method: "rule:path", rule_id: null })
    }
    const o = orbitData(db, { now: new Date("2026-10-27T00:00:00Z") })
    const arlo = o.ventures.find((v) => v.id === "arlo")!
    expect(arlo).toMatchObject({ last_ts: "2026-10-22T10:00:00Z", events_7d: 3, events_30d: 3, events_total: 3 })
    expect(arlo.recent[0]!.title).toBe("commit a2")
    expect(o.ventures.find((v) => v.id === "dusty")).toMatchObject({ last_ts: null, events_total: 0 })
    expect(o.ventures.at(-1)!.id).toBe("dusty")
    expect(o.edges).toEqual([{ a: "arlo", b: "presence", shared_days: 3 }])
  })

  it("a teammate's commits count as activity but do not move the founder's recency or edges", () => {
    const db = open(":memory:")
    syncVentures(db, [
      { id: "arlo", name: "Arlo", status: "active", folders: [] },
      { id: "conduit", name: "Conduit", status: "active", folders: [] },
    ])
    const days = ["2026-10-20", "2026-10-21", "2026-10-22"]
    ingestEvents(db, [
      commit("mine", "2026-10-10T10:00:00Z"),
      ...days.map((d, i) => ({ ...commit(`t${i}`, `${d}T10:00:00Z`), actor: "Usman" })),
      ...days.map((d, i) => ({ ...commit(`c${i}`, `${d}T12:00:00Z`), source: "git://~/r/conduit", actor: "me" })),
    ])
    for (const e of unattributedEvents(db)) {
      const v = e.source.endsWith("conduit") ? "conduit" : "arlo"
      attribute(db, { event_id: e.event_id, venture_id: v, confidence: 1, method: "rule:path", rule_id: null })
    }
    const o = orbitData(db, { now: new Date("2026-10-27T00:00:00Z") })
    expect(o.ventures.find((v) => v.id === "arlo")).toMatchObject({ last_ts: "2026-10-10T10:00:00Z", first_ts: "2026-10-10T10:00:00Z", events_7d: 3, events_total: 4 })
    expect(o.edges).toEqual([])
  })
})

describe("two writers", () => {
  // The daemon, the web server, the CLI and each briefing's tool server all write to one
  // file. A write transaction that opens with a read holds a snapshot; if another
  // connection commits before its first write, SQLite refuses the upgrade at once with
  // "database is locked", and no busy timeout applies. This is the collect stage's
  // failure, reproduced through ingestEvents: the body getter runs after its read and
  // before its write, which is where the other writer got in.
  it("ingestEvents survives another connection writing mid-transaction", () => {
    const tmp = mkdtempSync(join(tmpdir(), "orbit-lock-"))
    try {
      const file = join(tmp, "t.sqlite")
      const db = open(file)
      const other = new Database(file, { timeout: 0 })
      let otherWaited = false
      const event = {
        ...commit("a1", "2026-10-24T09:00:00Z"),
        get body() {
          try {
            other.prepare("INSERT INTO sync_state (source, cursor) VALUES ('other', 'x')").run()
          } catch (e) {
            otherWaited = /database is locked/.test((e as Error).message)
          }
          return "body"
        },
      }
      expect(ingestEvents(db, [event])).toEqual({ inserted: 1, updated: 0 })
      // The write lock was taken up front, so the other writer is the one that waits.
      expect(otherWaited).toBe(true)
      other.close()
      db.close()
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })
})

describe("write transactions", () => {
  it("all go through writeTx", () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..")
    const offenders: string[] = []
    const walk = (dir: string): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.name === "node_modules" || e.name.startsWith(".") || e.name === "dist") continue
        const p = join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) && /\.transaction\(/.test(readFileSync(p, "utf8").replace(/^\s*(\/\/|\*).*$/gm, ""))) offenders.push(p.slice(root.length + 1))
      }
    }
    walk(join(root, "packages"))
    walk(join(root, "apps"))
    expect(offenders).toEqual(["packages/db/src/open.ts"])
  })
})

describe("ventureTimeline", () => {
  it("returns only live attributions for the venture, newest first", async () => {
    const { ventureTimeline } = await import("./orbit.ts")
    const db = open(":memory:")
    ingestEvents(db, [commit("a", "2026-10-01T00:00:00Z"), commit("b", "2026-10-02T00:00:00Z"), commit("c", "2026-10-03T00:00:00Z")])
    const [a, b, c] = unattributedEvents(db)
    for (const e of [a!, b!]) attribute(db, { event_id: e.event_id, venture_id: "arlo", confidence: 1, method: "rule:path", rule_id: null })
    attribute(db, { event_id: c!.event_id, venture_id: "presence", confidence: 1, method: "rule:path", rule_id: null })
    expect(ventureTimeline(db, "arlo").map((e) => e.source_ref)).toEqual(["b", "a"])
  })
})

describe("activityRibbons", () => {
  it("counts live events per fortnight, oldest first, inside six months", async () => {
    const { activityRibbons } = await import("./orbit.ts")
    const db = open(":memory:")
    syncVentures(db, [
      { id: "arlo", name: "Arlo", status: "active", folders: [] },
      { id: "dusty", name: "Dusty", status: "active", folders: [] },
    ])
    const now = new Date("2026-10-27T12:00:00Z")
    const ago = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString().replace(/\.\d{3}Z$/, "Z")
    ingestEvents(db, [commit("a", ago(1)), commit("b", ago(15)), commit("c", ago(400))])
    for (const e of unattributedEvents(db)) {
      attribute(db, { event_id: e.event_id, venture_id: "arlo", confidence: 1, method: "rule:path", rule_id: null })
    }
    const ribbons = activityRibbons(db, now)
    const arlo = ribbons.get("arlo")!
    expect(arlo).toHaveLength(26)
    expect(arlo.at(-1)).toBe(1)
    expect(arlo.at(-2)).toBe(1)
    expect(arlo.reduce((s, n) => s + n, 0)).toBe(2)
    expect(ribbons.get("dusty")).toEqual(new Array(26).fill(0))
    expect(activityRibbons(db, now, 4, 7).get("arlo")).toEqual([0, 1, 0, 1])
  })

  it("keeps both decisions when two land in the same second", () => {
    const db = open(":memory:")
    ingestEvents(db, [{ source: "s", source_ref: "1", type: "git.commit", ts: "2026-10-01T00:00:00Z", subject: "/r/a", payload: {} }])
    const [e] = unattributedEvents(db)
    const at = new Date("2026-10-01T01:00:00Z")
    attribute(db, { event_id: e!.event_id, venture_id: "unknown", confidence: 0, method: "rule:none", rule_id: null }, at)
    attribute(db, { event_id: e!.event_id, venture_id: "arlo", confidence: 1, method: "rule:path", rule_id: null }, at)
    const rows = db.prepare("SELECT venture_id v, decided_at d, superseded_by s FROM event_ventures ORDER BY decided_at").all()
    expect(rows).toEqual([
      { v: "unknown", d: "2026-10-01T01:00:00Z", s: "2026-10-01T01:00:01Z" },
      { v: "arlo", d: "2026-10-01T01:00:01Z", s: null },
    ])
  })
})

describe("lastWorkingDay", () => {
  const setup = (events: Array<[string, string]>) => {
    const db = open(":memory:")
    ingestEvents(db, events.map(([v, ts], i) => ({ ...commit(`${v}${i}`, ts), source: `git://~/r/${v}` })))
    for (const e of unattributedEvents(db)) {
      attribute(db, { event_id: e.event_id, venture_id: e.source.slice("git://~/r/".length), confidence: 1, method: "rule:path", rule_id: null })
    }
    return db
  }

  it("finds the newest day before today in the founder's zone, ventures most recent first", async () => {
    const { lastWorkingDay } = await import("./orbit.ts")
    // 17:00 on 27 Oct in Karachi (UTC+5).
    const now = new Date("2026-10-27T12:00:00Z")
    const db = setup([
      ["orbit", "2026-10-27T04:00:00Z"], // today in Karachi: ignored
      ["presence", "2026-10-26T18:30:00Z"], // 23:30 on the 26th in Karachi, still the 26th
      ["founderopedia", "2026-10-26T12:00:00Z"],
      ["presence", "2026-10-25T20:00:00Z"], // 01:00 on the 26th in Karachi
      ["arlo", "2026-10-25T18:00:00Z"], // 23:00 on the 25th: an older day
      ["unknown", "2026-10-26T10:00:00Z"],
    ])
    expect(lastWorkingDay(db, { now, timeZone: "Asia/Karachi" })).toEqual({
      date: "2026-10-26",
      ventures: [
        { id: "presence", first_ts: "2026-10-25T20:00:00Z", last_ts: "2026-10-26T18:30:00Z", events: 2 },
        { id: "founderopedia", first_ts: "2026-10-26T12:00:00Z", last_ts: "2026-10-26T12:00:00Z", events: 1 },
      ],
    })
  })

  it("skips back over idle days, honours the venture filter, and is null with nothing to show", async () => {
    const { lastWorkingDay } = await import("./orbit.ts")
    const now = new Date("2026-10-27T12:00:00Z")
    const db = setup([
      ["presence", "2026-10-23T09:00:00Z"],
      ["arlo", "2026-10-22T09:00:00Z"],
      ["orbit", "2026-10-28T09:00:00Z"], // stamped in the future: counts as today
    ])
    expect(lastWorkingDay(db, { now, timeZone: "UTC" })?.date).toBe("2026-10-23")
    expect(lastWorkingDay(db, { now, timeZone: "UTC", ventureIds: ["arlo"] })).toEqual({
      date: "2026-10-22",
      ventures: [{ id: "arlo", first_ts: "2026-10-22T09:00:00Z", last_ts: "2026-10-22T09:00:00Z", events: 1 }],
    })
    expect(lastWorkingDay(db, { now, timeZone: "UTC", ventureIds: ["orbit"] })).toBeNull()
    expect(lastWorkingDay(db, { now, timeZone: "UTC", lookbackDays: 2 })).toBeNull()
  })

  it("recentWork: the founder's ventures in the last 36 hours, today included, newest first", async () => {
    const { recentWork } = await import("./orbit.ts")
    const now = new Date("2026-10-27T12:00:00Z")
    const db = setup([
      ["orbit", "2026-10-27T11:00:00Z"], // an hour ago
      ["presence", "2026-10-26T18:30:00Z"],
      ["orbit", "2026-10-26T01:00:00Z"], // 35 hours ago: inside
      ["arlo", "2026-10-25T23:59:00Z"], // 36 hours and a minute: outside
      ["unknown", "2026-10-27T10:00:00Z"],
      ["lavvo", "2026-10-28T09:00:00Z"], // stamped in the future (clock skew): counts as now
    ])
    expect(recentWork(db, { now })).toEqual([
      { id: "lavvo", first_ts: "2026-10-28T09:00:00Z", last_ts: "2026-10-28T09:00:00Z", events: 1 },
      { id: "orbit", first_ts: "2026-10-26T01:00:00Z", last_ts: "2026-10-27T11:00:00Z", events: 2 },
      { id: "presence", first_ts: "2026-10-26T18:30:00Z", last_ts: "2026-10-26T18:30:00Z", events: 1 },
    ])
    expect(recentWork(db, { now, ventureIds: ["presence"] }).map((v) => v.id)).toEqual(["presence"])
    expect(recentWork(db, { now, hours: 2 }).map((v) => v.id)).toEqual(["lavvo", "orbit"])
    expect(recentWork(db, { now: new Date("2026-11-27T12:00:00Z") })).toEqual([])
  })

  it("only the founder's own events make a working day", async () => {
    const { lastWorkingDay } = await import("./orbit.ts")
    const now = new Date("2026-10-27T12:00:00Z")
    const db = open(":memory:")
    ingestEvents(db, [
      { ...commit("t", "2026-10-26T09:00:00Z"), source: "git://~/r/conduit", actor: "Usman" },
      { ...commit("m", "2026-10-24T09:00:00Z"), source: "git://~/r/arlo", actor: "me" },
    ])
    for (const e of unattributedEvents(db)) {
      attribute(db, { event_id: e.event_id, venture_id: e.source.slice("git://~/r/".length), confidence: 1, method: "rule:path", rule_id: null })
    }
    expect(lastWorkingDay(db, { now, timeZone: "UTC" })).toEqual({
      date: "2026-10-24",
      ventures: [{ id: "arlo", first_ts: "2026-10-24T09:00:00Z", last_ts: "2026-10-24T09:00:00Z", events: 1 }],
    })
  })
})
