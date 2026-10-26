import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { ingestEvents, open } from "@orbit/db"
import { parseVentures } from "@orbit/attribute"
import { reattributeVenture, runStage } from "./pipeline.ts"

describe("attribute stage", () => {
  let root: string
  const prev = process.env.ORBIT_HOME
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "orbit-pipe-"))
    process.env.ORBIT_HOME = root
  })
  afterAll(() => {
    process.env.ORBIT_HOME = prev
    rmSync(root, { recursive: true, force: true })
  })

  it("attributes the ledger once and routes strays to unknown", async () => {
    const db = open(":memory:")
    const ventures = parseVentures(`ventures:\n  arlo:\n    folders: ["/r/arlo*"]\n`)
    ingestEvents(db, [
      { source: "git:///r/arlo", source_ref: "1", type: "git.commit", ts: "2026-10-01T00:00:00Z", subject: "/r/arlo-desktop", payload: {} },
      { source: "git:///r/misc", source_ref: "2", type: "git.commit", ts: "2026-10-01T00:00:00Z", subject: "/r/misc", payload: {} },
    ])
    const r = await runStage("attribute", { db, ventures, date: "2026-10-27" })
    expect(r.summary).toEqual({ attributed: 2, by_venture: { arlo: 1, unknown: 1 } })
    expect((await runStage("attribute", { db, ventures, date: "2026-10-27" })).summary).toMatchObject({ attributed: 0 })
    expect(db.prepare("SELECT status FROM run WHERE stage='attribute'").pluck().all()).toEqual(["ok", "ok"])
  })

  it("re-decides path attributions when a folder moves, keeping the old call as history", async () => {
    const db = open(":memory:")
    const before = parseVentures(`ventures:\n  arlo:\n    folders: ["/r/arlo*"]\n  other:\n    folders: ["/r/other"]\n`)
    ingestEvents(db, [
      { source: "git:///r/arlo-vault", source_ref: "1", type: "git.commit", ts: "2026-10-01T00:00:00Z", subject: "/r/arlo-vault", payload: {} },
      { source: "git:///r/arlo", source_ref: "2", type: "git.commit", ts: "2026-10-01T00:00:00Z", subject: "/r/arlo", payload: {} },
      { source: "git:///r/arlo", source_ref: "3", type: "git.commit", ts: "2026-10-01T00:00:00Z", subject: "/r/arlo", body: "Venture: other", payload: {} },
    ])
    await runStage("attribute", { db, ventures: before, date: "2026-10-27" })
    const live = () =>
      db
        .prepare(
          `SELECT e.source_ref r, ev.venture_id v FROM events e JOIN event_ventures ev ON ev.event_id = e.event_id
           WHERE ev.superseded_by IS NULL ORDER BY e.source_ref`
        )
        .all()
    expect(live()).toEqual([{ r: "1", v: "arlo" }, { r: "2", v: "arlo" }, { r: "3", v: "other" }])

    // Same call with nothing changed does nothing.
    expect(reattributeVenture(db, before)).toBe(0)

    const after = parseVentures(
      `ventures:\n  arlo:\n    folders: ["/r/arlo*"]\n  other:\n    folders: ["/r/other"]\n  vault:\n    folders: ["/r/arlo-vault"]\n`
    )
    expect(reattributeVenture(db, after)).toBe(1)
    expect(live()).toEqual([{ r: "1", v: "vault" }, { r: "2", v: "arlo" }, { r: "3", v: "other" }])
    expect(db.prepare("SELECT count(*) FROM event_ventures").pluck().get()).toBe(4)
  })

  it("records ga as not connected, and stays ok, when no token exists", async () => {
    const db = open(":memory:")
    const ventures = parseVentures(`ventures:\n  arlo:\n    ga_properties: ["properties/000000001"]\n`)
    const r = await runStage("snapshot", { db, ventures, date: "2026-10-27" })
    expect(r).toMatchObject({ status: "ok", summary: { ga: "not connected" } })
  })
})
