import { createHash } from "node:crypto"
import { ulid } from "ulid"
import type { DB } from "./open.ts"
import { rfc3339 } from "./paths.ts"

/** An event as a collector produces it, before it has an id. */
export interface EventInput {
  source: string
  source_ref: string
  type: string
  ts: string
  ts_end?: string | null
  actor?: string | null
  subject?: string | null
  title?: string | null
  body?: string | null
  payload: unknown
}

export interface EventRow extends Omit<EventInput, "payload"> {
  event_id: string
  observed_at: string
  payload: string
  payload_hash: string
  schema_ver: number
}

const BODY_CAP = 2000

/**
 * Append to the ledger. Idempotent on (source, source_ref): a re-run of the
 * same collector touches a row only when the upstream payload changed, and
 * never mints a second event_id for the same upstream thing.
 */
export function ingestEvents(db: DB, events: EventInput[]): { inserted: number; updated: number } {
  const stmt = db.prepare(`
    INSERT INTO events (event_id, source, source_ref, type, ts, ts_end, observed_at, actor, subject, title, body, payload, payload_hash)
    VALUES (@event_id, @source, @source_ref, @type, @ts, @ts_end, @observed_at, @actor, @subject, @title, @body, @payload, @payload_hash)
    ON CONFLICT(source, source_ref) DO UPDATE SET
      payload = excluded.payload,
      payload_hash = excluded.payload_hash,
      observed_at = excluded.observed_at
    WHERE events.payload_hash <> excluded.payload_hash
  `)
  const exists = db.prepare("SELECT 1 FROM events WHERE source = ? AND source_ref = ?").pluck()
  let inserted = 0
  let updated = 0
  const observed_at = rfc3339()
  db.transaction(() => {
    for (const e of events) {
      const payload = JSON.stringify(e.payload)
      const had = exists.get(e.source, e.source_ref) !== undefined
      const r = stmt.run({
        event_id: ulid(),
        source: e.source,
        source_ref: e.source_ref,
        type: e.type,
        ts: e.ts,
        ts_end: e.ts_end ?? null,
        observed_at,
        actor: e.actor ?? null,
        subject: e.subject ?? null,
        title: e.title ?? null,
        body: e.body ? e.body.slice(0, BODY_CAP) : null,
        payload,
        payload_hash: createHash("sha256").update(payload).digest("hex"),
      })
      if (r.changes > 0) had ? updated++ : inserted++
    }
  })()
  return { inserted, updated }
}

/** Events with no live attribution: the attribute stage's work list. */
export function unattributedEvents(db: DB): EventRow[] {
  return db
    .prepare(
      `SELECT e.* FROM events e
       WHERE NOT EXISTS (
         SELECT 1 FROM event_ventures ev
         WHERE ev.event_id = e.event_id AND ev.superseded_by IS NULL
       )
       ORDER BY e.ts`
    )
    .all() as EventRow[]
}

export interface Attribution {
  event_id: string
  venture_id: string
  confidence: number
  method: string
  rule_id: string | null
}

/**
 * Record an attribution. The previous live row, if any, is superseded rather
 * than deleted: corrections are history (D9).
 */
export function attribute(db: DB, a: Attribution, now: Date = new Date()): void {
  db.transaction(() => {
    // decided_at has one-second resolution and is half of the primary key. A
    // decision in the same second as the live one would otherwise skip the
    // supersede and overwrite it, so it is nudged to the next second: a
    // decision row is never updated, only superseded.
    const live = db
      .prepare(`SELECT decided_at FROM event_ventures WHERE event_id = ? AND superseded_by IS NULL`)
      .pluck()
      .get(a.event_id) as string | undefined
    let decided_at = rfc3339(now)
    if (live && live >= decided_at) decided_at = rfc3339(new Date(Date.parse(live) + 1000))
    db.prepare(`UPDATE event_ventures SET superseded_by = ? WHERE event_id = ? AND superseded_by IS NULL`).run(
      decided_at,
      a.event_id
    )
    db.prepare(
      `INSERT INTO event_ventures (event_id, venture_id, confidence, method, rule_id, decided_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(a.event_id, a.venture_id, a.confidence, a.method, a.rule_id, decided_at)
  })()
}

export interface VentureUpsert {
  id: string
  name: string
  status: "active" | "paused" | "sunset"
  url?: string | null
  folders: string[]
}

/** ventures.yml is the source of truth; the venture table mirrors it each run. */
export function syncVentures(db: DB, ventures: VentureUpsert[]): void {
  const stmt = db.prepare(
    `INSERT INTO venture (id, name, status, url, folder_glob) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, status = excluded.status,
       url = excluded.url, folder_glob = excluded.folder_glob`
  )
  db.transaction(() => {
    for (const v of ventures) stmt.run(v.id, v.name, v.status, v.url ?? null, v.folders.join(","))
  })()
}

export interface SyncState {
  source: string
  cursor: string | null
  last_run_at: string | null
  last_status: string | null
  last_error: string | null
}

export function getSyncState(db: DB, source: string): SyncState | undefined {
  return db.prepare("SELECT * FROM sync_state WHERE source = ?").get(source) as SyncState | undefined
}

export function setSyncState(db: DB, s: SyncState): void {
  db.prepare(
    `INSERT INTO sync_state (source, cursor, last_run_at, last_status, last_error)
     VALUES (@source, @cursor, @last_run_at, @last_status, @last_error)
     ON CONFLICT(source) DO UPDATE SET cursor = excluded.cursor, last_run_at = excluded.last_run_at,
       last_status = excluded.last_status, last_error = excluded.last_error`
  ).run(s)
}

export interface RunRecord {
  id: string
  stage: string
  started_at: string
}

export function startRun(db: DB, stage: string): RunRecord {
  const r = { id: ulid(), stage, started_at: rfc3339() }
  db.prepare("INSERT INTO run (id, stage, started_at, status) VALUES (?, ?, ?, 'partial')").run(
    r.id,
    r.stage,
    r.started_at
  )
  return r
}

export function finishRun(db: DB, id: string, status: "ok" | "failed" | "partial", summary: unknown): void {
  db.prepare("UPDATE run SET finished_at = ?, status = ?, summary = ? WHERE id = ?").run(
    rfc3339(),
    status,
    JSON.stringify(summary),
    id
  )
}

export interface SnapshotInput {
  venture_id: string
  metric: string
  /** Day the value is about (or the run day), YYYY-MM-DD; part of the key. */
  captured_at: string
  period_start?: string | null
  period_end?: string | null
  value_num?: number | null
  value_int?: number | null
  value_text?: string | null
  currency?: string | null
  source: string
  source_kind: "provider_metric" | "computed" | "scraped"
  provenance: unknown
}

/**
 * Write metric snapshots (docs/02). Idempotent on (venture_id, metric,
 * captured_at): a re-run replaces the value and provenance of the same day.
 */
export function upsertSnapshots(db: DB, rows: SnapshotInput[]): { inserted: number; updated: number } {
  const stmt = db.prepare(`
    INSERT INTO metric_snapshot (venture_id, metric, captured_at, period_start, period_end, value_num, value_int, value_text, currency, source, source_kind, provenance)
    VALUES (@venture_id, @metric, @captured_at, @period_start, @period_end, @value_num, @value_int, @value_text, @currency, @source, @source_kind, @provenance)
    ON CONFLICT(venture_id, metric, captured_at) DO UPDATE SET
      value_num = excluded.value_num, value_int = excluded.value_int,
      value_text = excluded.value_text, provenance = excluded.provenance
  `)
  const exists = db.prepare("SELECT 1 FROM metric_snapshot WHERE venture_id = ? AND metric = ? AND captured_at = ?").pluck()
  let inserted = 0
  let updated = 0
  db.transaction(() => {
    for (const r of rows) {
      if (exists.get(r.venture_id, r.metric, r.captured_at) !== undefined) updated++
      else inserted++
      stmt.run({
        period_start: null,
        period_end: null,
        value_num: null,
        value_int: null,
        value_text: null,
        currency: null,
        ...r,
        provenance: JSON.stringify(r.provenance),
      })
    }
  })()
  return { inserted, updated }
}
