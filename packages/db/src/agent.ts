import { createHash } from "node:crypto"
import { ulid } from "ulid"
import type { DB } from "./open.ts"
import { rfc3339 } from "./paths.ts"

export type AgentTrigger = "activity" | "nightly" | "weekly" | "manual" | "dig"

export interface AgentRunRow {
  id: string
  venture_id: string
  trigger: AgentTrigger
  started_at: string
  finished_at: string | null
  status: "running" | "ok" | "failed" | "partial"
  provider: string
  model: string | null
  turns: number | null
  cost_usd: number | null
  error: string | null
}

export interface ObservationRow {
  id: string
  run_id: string
  seq: number
  tool: string
  input: string
  output: string
  output_hash: string
  created_at: string
}

export interface BriefRow {
  venture_id: string
  date: string
  provider: string
  model: string | null
  input_ids: string
  raw_json: string
  valid_json: string
  report: string
  cost_usd: number | null
  created_at: string
}

const OUTPUT_CAP_BYTES = 200 * 1024
const KEEP_RUNS = 3

export function startAgentRun(db: DB, ventureId: string, trigger: AgentTrigger, provider: string): string {
  const id = ulid()
  db.prepare(
    "INSERT INTO agent_run (id, venture_id, trigger, started_at, status, provider) VALUES (?, ?, ?, ?, 'running', ?)"
  ).run(id, ventureId, trigger, rfc3339(), provider)
  return id
}

export function finishAgentRun(
  db: DB,
  id: string,
  r: { status: "ok" | "failed" | "partial"; model?: string; turns?: number; cost_usd?: number; error?: string }
): void {
  db.prepare(
    "UPDATE agent_run SET status = ?, finished_at = ?, model = ?, turns = ?, cost_usd = ?, error = ? WHERE id = ?"
  ).run(r.status, rfc3339(), r.model ?? null, r.turns ?? null, r.cost_usd ?? null, r.error ?? null, id)
}

/** Cut to at most `max` UTF-8 bytes without leaving a split character at the end. */
function capBytes(s: string, max: number): string {
  const buf = Buffer.from(s, "utf8")
  if (buf.length <= max) return s
  let end = max
  // Back up over continuation bytes (10xxxxxx) so the cut lands on a boundary.
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) end--
  return buf.subarray(0, end).toString("utf8")
}

/**
 * Record one tool call. The hash covers the full output so a capped row can
 * still be told apart from a different one; seq is allocated in the same
 * transaction as the insert so concurrent writers cannot collide.
 */
export function recordObservation(db: DB, runId: string, tool: string, input: unknown, output: string): string {
  const id = ulid()
  const hash = createHash("sha256").update(output).digest("hex")
  const inputJson = JSON.stringify(input) ?? "null"
  db.transaction(() => {
    const seq = db.prepare("SELECT COALESCE(MAX(seq), 0) + 1 FROM observation WHERE run_id = ?").pluck().get(runId) as number
    db.prepare(
      "INSERT INTO observation (id, run_id, seq, tool, input, output, output_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(id, runId, seq, tool, inputJson, capBytes(output, OUTPUT_CAP_BYTES), hash, rfc3339())
  }).immediate()
  return id
}

export function observations(db: DB, runId: string): ObservationRow[] {
  return db.prepare("SELECT * FROM observation WHERE run_id = ? ORDER BY seq").all(runId) as ObservationRow[]
}

/** One brief per (venture, date): a re-run the same day replaces it. */
export function saveBrief(
  db: DB,
  b: {
    venture_id: string
    date: string
    provider: string
    model: string | null
    input_ids: string[]
    raw_json: unknown
    valid_json: unknown
    report: unknown
    cost_usd: number | null
  }
): void {
  db.prepare(
    `INSERT OR REPLACE INTO brief (venture_id, date, provider, model, input_ids, raw_json, valid_json, report, cost_usd, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    b.venture_id,
    b.date,
    b.provider,
    b.model,
    JSON.stringify(b.input_ids),
    JSON.stringify(b.raw_json),
    JSON.stringify(b.valid_json),
    JSON.stringify(b.report),
    b.cost_usd,
    rfc3339()
  )
}

/**
 * Newest brief by date, with the run that produced it. A brief carries no
 * run id, so the run is the newest ok/partial one that started before the
 * brief was written.
 */
export function latestBrief(db: DB, ventureId: string): (BriefRow & { run: AgentRunRow | null }) | null {
  const brief = db.prepare("SELECT * FROM brief WHERE venture_id = ? ORDER BY date DESC LIMIT 1").get(ventureId) as
    | BriefRow
    | undefined
  if (!brief) return null
  const run = db
    .prepare(
      `SELECT * FROM agent_run
       WHERE venture_id = ? AND status IN ('ok','partial') AND started_at <= ?
       ORDER BY started_at DESC, id DESC LIMIT 1`
    )
    .get(ventureId, brief.created_at) as AgentRunRow | undefined
  return { ...brief, run: run ?? null }
}

export function lastSuccessfulRun(db: DB, ventureId: string): AgentRunRow | null {
  const row = db
    .prepare("SELECT * FROM agent_run WHERE venture_id = ? AND status = 'ok' ORDER BY started_at DESC, id DESC LIMIT 1")
    .get(ventureId) as AgentRunRow | undefined
  return row ?? null
}

/**
 * Ventures whose newest finished briefing run since `since` did not end ok, newest first.
 * Digs have their own panel and are left out; a venture gone quiet ages out of the list.
 */
export function failingBriefings(db: DB, since: string): Array<{ venture_id: string; status: string; error: string | null }> {
  return db
    .prepare(
      `SELECT venture_id, status, error FROM (
         SELECT venture_id, status, error, started_at,
                ROW_NUMBER() OVER (PARTITION BY venture_id ORDER BY started_at DESC, id DESC) n
         FROM agent_run WHERE trigger != 'dig' AND status != 'running' AND started_at >= ?
       ) WHERE n = 1 AND status != 'ok' ORDER BY started_at DESC`
    )
    .all(since) as Array<{ venture_id: string; status: string; error: string | null }>
}

/**
 * Retention: keep what each venture's latest brief cites, what each issue's latest
 * Dig cites, and everything from each venture's last few runs; delete the rest.
 * Returns the number of rows deleted.
 */
export function pruneObservations(db: DB): number {
  return db.transaction(() => {
    const keep = new Set<string>()
    const ventures = db
      .prepare("SELECT venture_id FROM agent_run UNION SELECT venture_id FROM brief")
      .pluck()
      .all() as string[]
    const cited = db.prepare("SELECT input_ids FROM brief WHERE venture_id = ? ORDER BY date DESC LIMIT 1").pluck()
    const recent = db
      .prepare(
        `SELECT o.id FROM observation o
         WHERE o.run_id IN (SELECT id FROM agent_run WHERE venture_id = ? ORDER BY started_at DESC, id DESC LIMIT ${KEEP_RUNS})`
      )
      .pluck()
    for (const v of ventures) {
      const raw = cited.get(v) as string | undefined
      if (raw) for (const id of JSON.parse(raw) as string[]) keep.add(id)
      for (const id of recent.all(v) as string[]) keep.add(id)
    }
    const digs = db
      .prepare(
        `SELECT valid_json FROM dig d
         WHERE d.id = (SELECT id FROM dig WHERE issue_id = d.issue_id ORDER BY created_at DESC, id DESC LIMIT 1)`
      )
      .pluck()
      .all() as string[]
    for (const json of digs) for (const id of citedIds(JSON.parse(json))) keep.add(id)
    const del = db.prepare("DELETE FROM observation WHERE id = ?")
    let n = 0
    for (const id of db.prepare("SELECT id FROM observation").pluck().all() as string[]) {
      if (!keep.has(id)) n += del.run(id).changes
    }
    return n
  })()
}

/** Every observation_id a validated result cites, wherever it sits in the shape. */
function citedIds(v: unknown): string[] {
  if (Array.isArray(v)) return v.flatMap(citedIds)
  if (v === null || typeof v !== "object") return []
  const o = v as Record<string, unknown>
  const own = typeof o.observation_id === "string" ? [o.observation_id] : []
  return [...own, ...Object.values(o).flatMap(citedIds)]
}
