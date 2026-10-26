import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { ingestEvents, open } from "@orbit/db"
import { parseVentures } from "@orbit/attribute"
import { runStage } from "./pipeline.ts"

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

  it("attributes the ledger once and routes strays to unknown", () => {
    const db = open(":memory:")
    const ventures = parseVentures(`ventures:\n  arlo:\n    folders: ["/r/arlo*"]\n`)
    ingestEvents(db, [
      { source: "git:///r/arlo", source_ref: "1", type: "git.commit", ts: "2026-10-01T00:00:00Z", subject: "/r/arlo-desktop", payload: {} },
      { source: "git:///r/misc", source_ref: "2", type: "git.commit", ts: "2026-10-01T00:00:00Z", subject: "/r/misc", payload: {} },
    ])
    const r = runStage("attribute", { db, ventures, date: "2026-10-27" })
    expect(r.summary).toEqual({ attributed: 2, by_venture: { arlo: 1, unknown: 1 } })
    expect(runStage("attribute", { db, ventures, date: "2026-10-27" }).summary).toMatchObject({ attributed: 0 })
    expect(db.prepare("SELECT status FROM run WHERE stage='attribute'").pluck().all()).toEqual(["ok", "ok"])
  })
})
