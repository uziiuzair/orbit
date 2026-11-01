import Database from "better-sqlite3"
import { createHash } from "node:crypto"
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"
import {
  finishAgentRun,
  lastSuccessfulRun,
  latestBrief,
  migrate,
  observations,
  open,
  pruneObservations,
  recordObservation,
  saveBrief,
  saveDig,
  startAgentRun,
} from "./index.ts"

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const brief = (date: string, input_ids: string[], venture_id = "arlo") => ({
  venture_id,
  date,
  provider: "claude-cli",
  model: null,
  input_ids,
  raw_json: { a: 1 },
  valid_json: { a: 1 },
  report: {},
  cost_usd: null,
})

describe("agent tables", () => {
  it("applies 003 on top of 002", () => {
    const migrations = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations")
    const tmp = mkdtempSync(join(tmpdir(), "orbit-mig-"))
    dirs.push(tmp)
    for (const f of readdirSync(migrations).filter((f) => f.startsWith("001") || f.startsWith("002"))) cpSync(join(migrations, f), join(tmp, f))
    const db = new Database(":memory:")
    db.pragma("foreign_keys = ON")
    expect(migrate(db, tmp)).toEqual(["001_init.sql", "002_events_fts_sync.sql"])
    expect(migrate(db)).toEqual(["003_agent.sql", "004_issues.sql", "005_git_all_authors.sql"])
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all()
    expect(tables).toContain("agent_run")
    expect(tables).toContain("observation")
  })

  it("numbers observations per run", () => {
    const db = open(":memory:")
    const a = startAgentRun(db, "arlo", "manual", "claude-cli")
    const b = startAgentRun(db, "arlo", "manual", "claude-cli")
    recordObservation(db, a, "t", { q: 1 }, "x")
    recordObservation(db, a, "t", { q: 2 }, "y")
    recordObservation(db, b, "t", { q: 3 }, "z")
    expect(observations(db, a).map((o) => o.seq)).toEqual([1, 2])
    expect(observations(db, b).map((o) => o.seq)).toEqual([1])
    expect(observations(db, a)[0]!.input).toBe('{"q":1}')
  })

  it("caps output at 200 KB by bytes and hashes the full text", () => {
    const db = open(":memory:")
    const run = startAgentRun(db, "arlo", "manual", "claude-cli")
    const big = "é".repeat(150_000) // 300,000 bytes, 150,000 chars
    recordObservation(db, run, "t", {}, big)
    const [o] = observations(db, run)
    expect(Buffer.byteLength(o!.output)).toBeLessThanOrEqual(204800)
    expect(Buffer.byteLength(o!.output)).toBeGreaterThan(204800 - 4)
    expect(o!.output).not.toContain("�")
    expect(o!.output_hash).toBe(createHash("sha256").update(big).digest("hex"))
  })

  it("finishes runs and finds the last successful one", () => {
    const db = open(":memory:")
    const r1 = startAgentRun(db, "arlo", "nightly", "claude-cli")
    finishAgentRun(db, r1, { status: "ok", model: "m", turns: 3, cost_usd: 0.1 })
    const r2 = startAgentRun(db, "arlo", "nightly", "claude-cli")
    finishAgentRun(db, r2, { status: "failed", error: "boom" })
    expect(lastSuccessfulRun(db, "arlo")?.id).toBe(r1)
    expect(lastSuccessfulRun(db, "nobody")).toBeNull()
  })

  it("saveBrief replaces the same (venture, date); latestBrief is newest by date", () => {
    const db = open(":memory:")
    saveBrief(db, brief("2026-10-01", ["a"]))
    saveBrief(db, brief("2026-10-02", ["b"]))
    saveBrief(db, brief("2026-10-01", ["c"]))
    expect(db.prepare("SELECT COUNT(*) FROM brief").pluck().get()).toBe(2)
    expect(db.prepare("SELECT input_ids FROM brief WHERE date = '2026-10-01'").pluck().get()).toBe('["c"]')
    expect(latestBrief(db, "arlo")?.date).toBe("2026-10-02")
    expect(latestBrief(db, "arlo")?.run).toBeNull()
    expect(latestBrief(db, "nobody")).toBeNull()
  })

  it("prunes to latest-brief citations plus the last 3 runs per venture", () => {
    const db = open(":memory:")
    const ins = db.prepare(
      "INSERT INTO agent_run (id, venture_id, trigger, started_at, status, provider) VALUES (?, ?, 'manual', ?, 'ok', 'p')"
    )
    const runs: string[] = []
    for (let i = 1; i <= 5; i++) {
      const id = `run${i}`
      ins.run(id, "arlo", `2026-10-0${i}T00:00:00Z`)
      runs.push(id)
    }
    ins.run("other1", "presence", "2026-10-01T00:00:00Z")
    const obs = runs.map((r) => recordObservation(db, r, "t", {}, r))
    const other = recordObservation(db, "other1", "t", {}, "o")
    // Old brief cites run1, latest cites run2: only the latest one counts.
    saveBrief(db, brief("2026-10-01", [obs[0]!]))
    saveBrief(db, brief("2026-10-04", [obs[1]!]))
    expect(pruneObservations(db)).toBe(1)
    const left = db.prepare("SELECT id FROM observation").pluck().all()
    expect(left).toContain(obs[1]) // cited by latest brief
    expect(left).toContain(obs[2]) // last 3 runs
    expect(left).toContain(obs[3])
    expect(left).toContain(obs[4])
    expect(left).toContain(other) // other venture's only run
    expect(left).not.toContain(obs[0])
  })
  it("prune keeps observations cited by each issue's latest dig", () => {
    const db = open(":memory:")
    const ins = db.prepare(
      "INSERT INTO agent_run (id, venture_id, trigger, started_at, status, provider) VALUES (?, ?, 'dig', ?, 'ok', 'p')"
    )
    const runs: string[] = []
    for (let i = 1; i <= 5; i++) {
      ins.run(`run${i}`, "arlo", `2026-10-0${i}T00:00:00Z`)
      runs.push(`run${i}`)
    }
    const obs = runs.map((r) => recordObservation(db, r, "t", {}, r))
    db.prepare(
      "INSERT INTO issue (id, venture_id, origin, kind, title, repo, first_seen, last_seen) VALUES ('i1', 'arlo', 'agent', 'decide', 'T', NULL, 'x', 'x')"
    ).run()
    const dig = (run: string, at: string, cites: string) =>
      saveDig(db, {
        issue_id: "i1",
        run_id: run,
        created_at: at,
        valid_json: JSON.stringify({
          status: "open",
          status_line: { text: "s", sources: [{ observation_id: cites, quote: "q", verified: true }] },
          latest: [],
          next_step: null,
        }),
        report: "{}",
      })
    // The older dig cites run1, the latest cites run2: only the latest one counts.
    dig("run1", "2026-10-01T00:00:00Z", obs[0]!)
    dig("run2", "2026-10-02T00:00:00Z", obs[1]!)
    expect(pruneObservations(db)).toBe(1)
    const left = db.prepare("SELECT id FROM observation").pluck().all()
    expect(left).toContain(obs[1])
    expect(left).not.toContain(obs[0])
  })
})
