import type { DB } from "./open.ts"

/**
 * Read model for the dashboard orbit. Everything here is SQL over the ledger
 * and the live (unsuperseded) attributions; nothing is inferred by a model.
 */

export interface OrbitActivity {
  event_id: string
  type: string
  ts: string
  title: string | null
  subject: string | null
}

export interface OrbitVenture {
  id: string
  name: string
  status: "active" | "paused" | "sunset"
  url: string | null
  /** The founder's newest attributed event, RFC 3339, or null if they have none. */
  last_ts: string | null
  first_ts: string | null
  /** Counts include teammates' commits. */
  events_7d: number
  events_30d: number
  events_90d: number
  events_total: number
  recent: OrbitActivity[]
}

/** Two ventures worked on the same days: the context switches you actually make. */
export interface OrbitEdge {
  a: string
  b: string
  shared_days: number
}

export interface OrbitData {
  now: string
  ventures: OrbitVenture[]
  edges: OrbitEdge[]
  ledger: {
    events: number
    unknown: number
    last_collect: { finished_at: string | null; status: string } | null
  }
}

const DAY = 86_400_000

/**
 * The founder's own events. Teammates' commits count as a venture's activity
 * (counts, ribbons, briefing triggers), but where the founder's attention went
 * (the orbit's placement, shared days, where they left off) is theirs alone.
 * Events with no actor predate the column's use and are the founder's.
 */
const MINE = "(e.actor IS NULL OR e.actor = 'me')"

export interface OrbitOptions {
  now?: Date
  recentPerVenture?: number
  /** Window for shared-day edges. */
  edgeDays?: number
  /** Minimum shared active days before two ventures get a line. */
  edgeMinDays?: number
}

export function orbitData(db: DB, opts: OrbitOptions = {}): OrbitData {
  const now = opts.now ?? new Date()
  const iso = (msAgo: number) => new Date(now.getTime() - msAgo).toISOString().replace(/\.\d{3}Z$/, "Z")
  const recentN = opts.recentPerVenture ?? 6
  const edgeDays = opts.edgeDays ?? 30
  const edgeMin = opts.edgeMinDays ?? 3

  const rows = db
    .prepare(
      `WITH live AS (
         SELECT ev.venture_id, e.event_id, e.ts, ${MINE} AS mine
         FROM event_ventures ev JOIN events e USING (event_id)
         WHERE ev.superseded_by IS NULL
       )
       SELECT v.id, v.name, v.status, v.url,
              MAX(CASE WHEN l.mine THEN l.ts END) AS last_ts,
              MIN(CASE WHEN l.mine THEN l.ts END) AS first_ts,
              COUNT(l.event_id) AS events_total,
              SUM(l.ts >= @d7) AS events_7d,
              SUM(l.ts >= @d30) AS events_30d,
              SUM(l.ts >= @d90) AS events_90d
       FROM venture v LEFT JOIN live l ON l.venture_id = v.id
       GROUP BY v.id
       ORDER BY last_ts IS NULL, last_ts DESC`
    )
    .all({ d7: iso(7 * DAY), d30: iso(30 * DAY), d90: iso(90 * DAY) }) as Array<
    Omit<OrbitVenture, "recent">
  >

  const recentStmt = db.prepare(
    `SELECT e.event_id, e.type, e.ts, e.title, e.subject
     FROM event_ventures ev JOIN events e USING (event_id)
     WHERE ev.venture_id = ? AND ev.superseded_by IS NULL
     ORDER BY e.ts DESC LIMIT ?`
  )

  const ventures: OrbitVenture[] = rows.map((r) => ({
    ...r,
    events_7d: r.events_7d ?? 0,
    events_30d: r.events_30d ?? 0,
    events_90d: r.events_90d ?? 0,
    recent: recentStmt.all(r.id, recentN) as OrbitActivity[],
  }))

  const edges = db
    .prepare(
      `WITH days AS (
         SELECT DISTINCT ev.venture_id AS v, substr(e.ts, 1, 10) AS d
         FROM event_ventures ev JOIN events e USING (event_id)
         WHERE ev.superseded_by IS NULL AND ev.venture_id NOT IN ('unknown', 'personal')
           AND e.ts >= @since AND ${MINE}
       )
       SELECT a.v AS a, b.v AS b, COUNT(*) AS shared_days
       FROM days a JOIN days b ON a.d = b.d AND a.v < b.v
       GROUP BY a.v, b.v
       HAVING COUNT(*) >= @min
       ORDER BY shared_days DESC`
    )
    .all({ since: iso(edgeDays * DAY), min: edgeMin }) as OrbitEdge[]

  const events = db.prepare("SELECT COUNT(*) FROM events").pluck().get() as number
  const unknown = db
    .prepare("SELECT COUNT(*) FROM event_ventures WHERE venture_id = 'unknown' AND superseded_by IS NULL")
    .pluck()
    .get() as number
  const last_collect =
    (db
      .prepare("SELECT finished_at, status FROM run WHERE stage = 'collect' ORDER BY started_at DESC LIMIT 1")
      .get() as { finished_at: string | null; status: string } | undefined) ?? null

  return { now: now.toISOString(), ventures, edges, ledger: { events, unknown, last_collect } }
}

/**
 * Live event counts per venture in fixed cells counted back from `now`, oldest
 * first: the roster's activity ribbon. Cells are whole `cellDays` spans ending
 * at `now`, so the last cell is always "the last two weeks" however the
 * calendar falls. An event stamped slightly in the future (clock skew between
 * machines) counts as now. Every venture gets a row, even one with no events.
 */
export function activityRibbons(db: DB, now: Date, cells = 26, cellDays = 14): Map<string, number[]> {
  const since = new Date(now.getTime() - cells * cellDays * DAY).toISOString().replace(/\.\d{3}Z$/, "Z")
  const out = new Map<string, number[]>()
  for (const id of db.prepare("SELECT id FROM venture").pluck().all() as string[]) {
    out.set(id, new Array<number>(cells).fill(0))
  }
  const rows = db
    .prepare(
      `SELECT ev.venture_id AS id,
              MAX(0, CAST((julianday(@now) - julianday(e.ts)) / @cellDays AS INTEGER)) AS back,
              COUNT(*) AS n
       FROM event_ventures ev JOIN events e USING (event_id)
       WHERE ev.superseded_by IS NULL AND e.ts >= @since
       GROUP BY id, back`
    )
    .all({ now: now.toISOString(), cellDays, since }) as Array<{ id: string; back: number; n: number }>
  for (const r of rows) {
    if (r.back >= cells) continue
    const row = out.get(r.id) ?? new Array<number>(cells).fill(0)
    row[cells - 1 - r.back] = r.n
    out.set(r.id, row)
  }
  return out
}

export interface TimelineEvent extends OrbitActivity {
  source: string
  source_ref: string
  body: string | null
  method: string
}

/** One venture's ledger, newest first: the timeline on /v/[id]. */
export function ventureTimeline(db: DB, id: string, limit = 200): TimelineEvent[] {
  return db
    .prepare(
      `SELECT e.event_id, e.type, e.ts, e.title, e.subject, e.source, e.source_ref, e.body, ev.method
       FROM event_ventures ev JOIN events e USING (event_id)
       WHERE ev.venture_id = ? AND ev.superseded_by IS NULL
       ORDER BY e.ts DESC LIMIT ?`
    )
    .all(id, limit) as TimelineEvent[]
}

export interface WorkingDay {
  /** Calendar date, YYYY-MM-DD, in `timeZone`. */
  date: string
  /** Ventures with live events that day, most recently touched first. */
  ventures: Array<{ id: string; first_ts: string; last_ts: string; events: number }>
}

export interface WorkingDayOptions {
  now?: Date
  /** IANA zone the founder's days are counted in; the machine's own zone by default. */
  timeZone?: string
  /** Only these ventures count; every attributed venture when omitted. */
  ventureIds?: string[]
  /** How far back to look for a day with any activity. */
  lookbackDays?: number
}

export interface RecentWorkOptions {
  now?: Date
  /** How far back the window reaches. */
  hours?: number
  /** Only these ventures count; every attributed venture when omitted. */
  ventureIds?: string[]
}

/**
 * The ventures the founder touched in the last `hours` (36 by default), today included,
 * most recently touched first. A rolling window rather than a calendar day, so work from
 * this morning and from last night show together. An event stamped after `now` (clock
 * skew) is inside the window. Empty when nothing happened in it.
 */
export function recentWork(db: DB, opts: RecentWorkOptions = {}): WorkingDay["ventures"] {
  const now = opts.now ?? new Date()
  const since = new Date(now.getTime() - (opts.hours ?? 36) * 3_600_000).toISOString().replace(/\.\d{3}Z$/, "Z")
  const only = opts.ventureIds ? new Set(opts.ventureIds) : null
  const rows = db
    .prepare(
      `SELECT ev.venture_id AS id, e.ts
       FROM event_ventures ev JOIN events e USING (event_id)
       WHERE ev.superseded_by IS NULL AND ev.venture_id NOT IN ('unknown', 'personal')
         AND e.ts >= ? AND ${MINE}
       ORDER BY e.ts DESC`
    )
    .all(since) as Array<{ id: string; ts: string }>
  const byVenture = new Map<string, WorkingDay["ventures"][number]>()
  for (const r of rows) {
    if (only && !only.has(r.id)) continue
    const v = byVenture.get(r.id)
    if (v) {
      v.events++
      v.first_ts = r.ts
    } else byVenture.set(r.id, { id: r.id, first_ts: r.ts, last_ts: r.ts, events: 1 })
  }
  return [...byVenture.values()]
}

/**
 * The founder's last working day before today: the newest calendar day, in their own
 * time zone, on which any venture has a live event. Today never counts, since the
 * question is where they left off. An event stamped after `now` (clock skew) counts as
 * today. Null when nothing happened inside the lookback.
 */
export function lastWorkingDay(db: DB, opts: WorkingDayOptions = {}): WorkingDay | null {
  const now = opts.now ?? new Date()
  const dayOf = new Intl.DateTimeFormat("en-CA", { timeZone: opts.timeZone, year: "numeric", month: "2-digit", day: "2-digit" })
  const today = dayOf.format(now)
  const since = new Date(now.getTime() - (opts.lookbackDays ?? 60) * DAY).toISOString().replace(/\.\d{3}Z$/, "Z")
  const only = opts.ventureIds ? new Set(opts.ventureIds) : null

  const rows = db
    .prepare(
      `SELECT ev.venture_id AS id, e.ts
       FROM event_ventures ev JOIN events e USING (event_id)
       WHERE ev.superseded_by IS NULL AND ev.venture_id NOT IN ('unknown', 'personal')
         AND e.ts >= ? AND ${MINE}
       ORDER BY e.ts DESC`
    )
    .all(since) as Array<{ id: string; ts: string }>

  let date: string | null = null
  const byVenture = new Map<string, WorkingDay["ventures"][number]>()
  for (const r of rows) {
    if (only && !only.has(r.id)) continue
    const t = Date.parse(r.ts)
    if (Number.isNaN(t)) continue
    const day = dayOf.format(new Date(Math.min(t, now.getTime())))
    if (day >= today) continue
    // Rows come newest first, so the first day past today is the one, and older days end it.
    date ??= day
    if (day !== date) break
    const v = byVenture.get(r.id)
    if (v) {
      v.events++
      v.first_ts = r.ts
    } else byVenture.set(r.id, { id: r.id, first_ts: r.ts, last_ts: r.ts, events: 1 })
  }
  return date ? { date, ventures: [...byVenture.values()] } : null
}
