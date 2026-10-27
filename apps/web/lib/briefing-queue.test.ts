import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { BriefingQueue, mcpConfig, repoRoot } from "@orbit/agent"
import { attribute, open, saveBrief, syncVentures, type DB } from "@orbit/db"
import { loadVentures } from "@orbit/attribute"
import { runNightly, staleVentures } from "./briefing-queue"

let home: string
let db: DB
const saved = process.env.ORBIT_HOME

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "orbit-queue-"))
  process.env.ORBIT_HOME = home
  writeFileSync(join(home, "ventures.yml"), "ventures:\n  a:\n    name: A\n    folders: [/x/a]\n  b:\n    name: B\n    folders: [/x/b]\n  c:\n    name: C\n    folders: [/x/c]\n    track: false\n")
  db = open()
  syncVentures(db, loadVentures())
})
afterEach(() => {
  db.close()
  rmSync(home, { recursive: true, force: true })
  if (saved === undefined) delete process.env.ORBIT_HOME
  else process.env.ORBIT_HOME = saved
})

function event(id: string, venture: string, ts: string) {
  db.prepare(
    "INSERT INTO events (event_id, source, source_ref, type, ts, observed_at, payload, payload_hash) VALUES (?, 'git://x', ?, 'git.commit', ?, ?, '{}', ?)",
  ).run(id, id, ts, ts, id)
  attribute(db, { event_id: id, venture_id: venture, method: "rule:path", confidence: 1, rule_id: null })
}

function brief(venture: string) {
  saveBrief(db, { venture_id: venture, date: "2026-10-26", provider: "claude-cli", model: null, input_ids: [], raw_json: {}, valid_json: {}, report: {}, cost_usd: null })
}

describe("nightly job", () => {
  it("queues stale tracked ventures, prunes, and adds the weekly set on Mondays", () => {
    event("e1", "a", "2999-01-01T00:00:00Z")
    brief("a")
    brief("b")
    const calls: string[] = []
    const q = new BriefingQueue(async (id, t) => void calls.push(`${id}:${t}`))
    const nightly = vi.spyOn(q, "nightly")
    const weekly = vi.spyOn(q, "weekly")
    expect(staleVentures(db, ["a", "b"])).toEqual(["a"])
    runNightly(q, db, new Date("2026-10-27T05:00:00")) // a Tuesday
    expect(nightly).toHaveBeenCalledWith(["a"])
    expect(weekly).not.toHaveBeenCalled()
    runNightly(q, db, new Date("2026-10-26T05:00:00")) // a Monday
    expect(weekly).toHaveBeenCalledWith(["a", "b"])
  })
})

describe("repo resolution", () => {
  it("builds the MCP config against this checkout from a bundled location", () => {
    const root = repoRoot()
    expect(repoRoot(join(root, "apps", "web", ".next", "server", "chunks", "x.js"))).toBe(root)
    const cfg = mcpConfig("run1", "a")
    expect(cfg.mcpServers.orbit.args[2]).toBe(join(root, "packages", "cli", "src", "cli.ts"))
    expect(cfg.mcpServers.orbit.args[1]).toMatch(/^file:.*tsx/)
  })
})
