import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { open, recordIssues } from "@orbit/db"
import { digIssue, fixIssue } from "./issue-actions.ts"

// The Dig and Fix actions return their failures, with a code the panel acts on, so the
// words survive a production build (which hides a thrown server-action message).
describe("issue actions", () => {
  let home: string
  const prev = process.env.ORBIT_HOME
  let issueId: string

  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), "orbit-actions-")))
    process.env.ORBIT_HOME = join(home, "orbit")
    mkdirSync(join(home, "orbit"))
    // Two plain folders and an agent issue with no repo: Fix cannot choose a folder alone.
    for (const f of ["a", "b"]) mkdirSync(join(home, f))
    writeFileSync(join(home, "orbit", "ventures.yml"), `ventures:\n  app:\n    folders: [${join(home, "a")}, ${join(home, "b")}]\n`)
    const db = open()
    try {
      db.prepare("INSERT INTO venture (id, name, status) VALUES ('app', 'App', 'active')").run()
      issueId = recordIssues(db, {
        ventureId: "app",
        now: new Date(),
        source: "brief:01RUN",
        facts: null,
        agent: [{ id: null, origin: "agent", kind: "decide", title: "Pick a name", context: "Two names.", repo: null, sources: [] }],
      }).agent[0]!
    } finally {
      db.close()
    }
  })

  afterEach(() => {
    if (prev === undefined) delete process.env.ORBIT_HOME
    else process.env.ORBIT_HOME = prev
    rmSync(home, { recursive: true, force: true })
  })

  it("fix asks for a folder with the pick-folder code instead of throwing", async () => {
    expect(await fixIssue("app", issueId, undefined, { platform: "linux", pathEnv: "" })).toEqual({
      ok: false,
      code: "pick-folder",
      error: "Pick a folder for this fix.",
    })
  })

  it("fix and dig on an unknown issue answer unknown-issue with a readable error", async () => {
    const unknown = { ok: false, code: "unknown-issue", error: "That issue is no longer known to Orbit. Refresh the page." }
    expect(await fixIssue("app", "01NOPE", undefined, { platform: "linux", pathEnv: "" })).toEqual(unknown)
    const queued: string[] = []
    expect(digIssue("app", "01NOPE", { dig: (id) => queued.push(id) })).toEqual(unknown)
    expect(queued).toEqual([])
  })

  it("any other failure comes back as code error with its message", async () => {
    expect(await fixIssue("app", issueId, join(home, "elsewhere"), { platform: "linux", pathEnv: "" })).toEqual({
      ok: false,
      code: "error",
      error: "That folder is not one of App's folders.",
    })
    expect(digIssue("gone", issueId, { dig: () => {} })).toEqual({ ok: false, code: "error", error: "unknown venture gone" })
  })

  it("dig queues a known issue and fix opens in a chosen folder", async () => {
    const queued: string[] = []
    expect(digIssue("app", issueId, { dig: (id) => queued.push(id) })).toEqual({ ok: true })
    expect(queued).toEqual([issueId])
    const r = await fixIssue("app", issueId, join(home, "a"), { platform: "linux", pathEnv: "", conduitAppInstalled: false })
    expect(r).toMatchObject({ ok: true, target: "copy", worktree: null })
  })
})
