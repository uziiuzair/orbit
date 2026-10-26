import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join } from "node:path"
import {
  activityRibbons,
  dbPath,
  expandHome,
  openReadonly,
  orbitHome,
  orbitData,
  type OrbitData,
  type OrbitVenture,
} from "@orbit/db"
import {
  compareTraffic,
  computeLanes,
  propertyName,
  repoFolders,
  type GaProperty,
  type LaneGraph,
  type TrafficComparison,
} from "@orbit/collectors"
import { globMatcher, loadVentures, unclaimedRepos, venturesPath, type VentureConfig } from "@orbit/attribute"
import { loadConfig } from "@orbit/daemon/config"
import { suggestGaMapping } from "./ga-match.ts"
import { place, type Ring } from "./orbit-layout.ts"
import { ribbonLevels, rosterStatus, venturesError } from "./roster.ts"

/**
 * The UI's reads. The database is opened read-only and never migrated here;
 * the only writes the server makes go through the pipeline stages (lib/live.ts
 * and app/ventures/actions.ts), the same code `orbit run` uses. A missing
 * database or ventures.yml is a state to explain, not an error to throw.
 */

/** What a page shows instead of itself while ventures.yml does not parse. */
export interface VenturesError {
  error: string
}

/**
 * ventures.yml, null when there is none yet. One the founder has hand-edited
 * into an invalid state is reported, not thrown, so every page can say what
 * is wrong with it instead of failing.
 */
function ventures(): VentureConfig[] | VenturesError | null {
  if (!existsSync(venturesPath())) return null
  try {
    return loadVentures()
  } catch (e) {
    return { error: venturesError(e) }
  }
}

function isError<T extends object>(v: T | VenturesError): v is VenturesError {
  return "error" in v
}

function withDb<T>(fn: (db: ReturnType<typeof openReadonly>) => T): T | null {
  const file = dbPath()
  if (!existsSync(file)) return null
  const db = openReadonly(file)
  try {
    return fn(db)
  } finally {
    db.close()
  }
}

/** The orbit, limited to the ventures marked tracked in ventures.yml. */
export function readOrbit(): OrbitData | VenturesError | null {
  const v = ventures()
  if (v && isError(v)) return v
  const data = withDb((db) => orbitData(db))
  if (!data || !v) return data
  const tracked = new Set(v.filter((x) => x.track).map((x) => x.id))
  return {
    ...data,
    ventures: data.ventures.filter((x) => tracked.has(x.id)),
    edges: data.edges.filter((e) => tracked.has(e.a) && tracked.has(e.b)),
  }
}

export interface VenturePage {
  venture: OrbitVenture
  config: VentureConfig | null
  graph: LaneGraph
  /** Null when the venture has no Google Analytics property mapped. */
  traffic: Traffic | null
  /** The agent's briefing; always null until the agent exists (Task 18). */
  brief: null
}

/**
 * Everything the venture page shows. The lane graph is read from git on each
 * request rather than stored: computeLanes keeps each repo's answer until its
 * git state changes, so a refresh with nothing new costs stat calls, and a
 * stored copy would lag the worktrees the founder is committing in. A venture
 * with no folders, or folders with no repo, gets an empty graph.
 */
export function readVenturePage(id: string): VenturePage | VenturesError | null {
  const all = ventures()
  if (all && isError(all)) return all
  const config = all?.find((v) => v.id === id) ?? null
  const found = withDb((db) => {
    const venture = orbitData(db, { recentPerVenture: 0 }).ventures.find((v) => v.id === id) ?? null
    return venture && { venture, traffic: config?.ga_properties.length ? readTraffic(db, id) : null }
  })
  if (!found) return null
  const graph = computeLanes(config ? repoFolders(config.folders) : [], new Date())
  return { ...found, config, graph, brief: null }
}

/** A mapped venture's last 14 days of visitors; `days` empty until the first snapshot lands. */
export interface Traffic {
  /** 14 calendar days ending at `end`, oldest first; days GA left out count 0. */
  days: Array<{ date: string; users: number }>
  end: string | null
  comparison: TrafficComparison
}

const DAY_MS = 86_400_000

/**
 * Read from the snapshots the nightly GA collect wrote, never from Google at
 * page load. The fortnight ends on the last snapshot run rather than the newest
 * day with visitors: GA omits empty days, so a quiet site would otherwise look
 * like it stopped at its last visit.
 */
function readTraffic(db: ReturnType<typeof openReadonly>, id: string): Traffic {
  const top = db
    .prepare(
      "SELECT captured_at, value_text FROM metric_snapshot WHERE venture_id = ? AND metric = 'top_pages_7d' ORDER BY captured_at DESC LIMIT 1"
    )
    .get(id) as { captured_at: string; value_text: string | null } | undefined
  const newest = db
    .prepare("SELECT MAX(captured_at) d FROM metric_snapshot WHERE venture_id = ? AND metric = 'visitors_1d'")
    .get(id) as { d: string | null }
  const end = [top?.captured_at, newest.d].filter((x): x is string => !!x).sort().pop() ?? null
  if (!end) return { days: [], end: null, comparison: compareTraffic([], []) }

  const t = Date.parse(end)
  const dates = Array.from({ length: 14 }, (_, i) => new Date(t - (13 - i) * DAY_MS).toISOString().slice(0, 10))
  const rows = db
    .prepare(
      "SELECT captured_at date, value_int users FROM metric_snapshot WHERE venture_id = ? AND metric = 'visitors_1d' AND captured_at BETWEEN ? AND ?"
    )
    .all(id, dates[0], end) as Array<{ date: string; users: number | null }>
  const byDate = new Map(rows.map((r) => [r.date, r.users ?? 0]))
  const days = dates.map((date) => ({ date, users: byDate.get(date) ?? 0 }))

  let pages: TrafficComparison["top_pages"] = []
  try {
    pages = top?.value_text ? ((JSON.parse(top.value_text) as TrafficComparison).top_pages ?? []) : []
  } catch {
    // A snapshot that does not parse costs the pages, not the chart.
  }
  return { days, end, comparison: compareTraffic(days, pages, end) }
}

/**
 * The property list the last GA collect wrote to ~/.orbit/ga-properties.json.
 * Null when there is none: Google Analytics is not connected, or no snapshot
 * has run since it was.
 */
export function readGaProperties(): GaProperty[] | null {
  const file = join(orbitHome(), "ga-properties.json")
  if (!existsSync(file)) return null
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as { properties?: GaProperty[] } | GaProperty[]
    const list = Array.isArray(raw) ? raw : (raw.properties ?? [])
    return list.filter((p) => typeof p?.id === "string").map((p) => ({ id: p.id, name: p.name ?? p.id, website: p.website ?? null }))
  } catch {
    return null
  }
}

/** One property on the Ventures page, with the venture it belongs to. */
export interface GaRow extends GaProperty {
  /** The confirmed venture when ventures.yml names one, else the suggestion. */
  venture: string | null
  confirmed: boolean
}

/** What ventures.yml already says wins; a suggestion only fills a property no venture claims. */
function gaRows(properties: GaProperty[], config: VentureConfig[]): GaRow[] {
  const confirmed = new Map<string, string>()
  for (const v of config) for (const p of v.ga_properties) confirmed.set(propertyName(p), v.id)
  const suggested = new Map<string, string>()
  for (const [venture, ids] of suggestGaMapping(properties, config)) for (const p of ids) suggested.set(p, venture)
  return properties.map((p) => {
    const mine = confirmed.get(propertyName(p.id))
    return { ...p, venture: mine ?? suggested.get(p.id) ?? null, confirmed: mine !== undefined }
  })
}

/** One venture on the roster, everything the row draws. */
export interface RosterRow {
  id: string
  name: string
  /** The venture's folders with globs expanded to what is on disk, for display. */
  folders: string[]
  track: boolean
  ring: Ring
  drift: number
  quiet: boolean
  days_since: number | null
  last_ts: string | null
  /** 26 fortnights, oldest first: raw counts and their 0..100 shades. */
  ribbon: number[]
  levels: number[]
  status: string
}

export interface RosterView {
  now: string
  root: string
  rows: RosterRow[]
  unclaimed: string[]
  /** Null when Google Analytics has no property list yet. */
  ga: GaRow[] | null
}

/**
 * ventures.yml folders as the founder would name them: `~/ooozzy/arlo*` is every
 * folder it matches, not a pattern. A glob that matches nothing stays
 * as written, so the row still says what the venture claims.
 */
function expandFolders(globs: string[]): string[] {
  const out: string[] = []
  for (const g of globs) {
    if (!g.includes("*")) {
      out.push(g)
      continue
    }
    const parent = dirname(expandHome(g))
    const match = globMatcher(g)
    let hits: string[] = []
    try {
      hits = readdirSync(parent)
        .map((name) => join(parent, name))
        .filter((p) => match(p) && statSync(p).isDirectory())
        .sort()
    } catch {
      // Parent folder missing: show the glob itself.
    }
    out.push(...(hits.length ? hits : [g]))
  }
  return [...new Set(out)]
}

/**
 * The Ventures page. Every venture in ventures.yml, tracked or not, with where
 * it sits on the orbit and six months of ledger activity, newest activity
 * first.
 *
 * `waiting` comes from the agent's brief (Task 18) and open worktrees from git;
 * both read 0 here for now. Counting worktrees means git calls per repo on
 * every 30 s refresh of a page listing every venture, and the brief will carry
 * them anyway.
 */
export function readRoster(): RosterView | VenturesError | null {
  const config = ventures()
  if (!config || isError(config)) return config
  const now = new Date()
  const ledger =
    withDb((db) => ({
      data: orbitData(db, { now, recentPerVenture: 0 }),
      ribbons: activityRibbons(db, now),
    })) ?? null
  const placed = new Map(ledger ? place(ledger.data).map((p) => [p.id, p]) : [])
  const ribbons = config.map((v) => ledger?.ribbons.get(v.id) ?? new Array<number>(26).fill(0))
  const levels = ribbonLevels(ribbons)

  const rows = config.map((v, i): RosterRow => {
    const p = placed.get(v.id)
    const days = p?.days_since ?? null
    const quiet = p?.quiet ?? false
    return {
      id: v.id,
      name: v.name,
      folders: expandFolders(v.folders),
      track: v.track,
      ring: p?.ring ?? "drifting",
      drift: p?.drift ?? 1,
      quiet,
      days_since: days,
      last_ts: p?.last_ts ?? null,
      ribbon: ribbons[i]!,
      levels: levels[i]!,
      status: rosterStatus({ track: v.track, quiet, days_since: days, waiting: 0, open_worktrees: 0 }),
    }
  })
  // Sorted by activity alone, tracked or not, so flipping a switch never moves
  // the row out from under the pointer.
  rows.sort((a, b) => (b.last_ts ?? "").localeCompare(a.last_ts ?? "") || a.name.localeCompare(b.name))

  const root = loadConfig().ooozzyRoot
  const properties = readGaProperties()
  return {
    now: now.toISOString(),
    root,
    rows,
    unclaimed: unclaimedRepos(root, config),
    ga: properties && gaRows(properties, config),
  }
}
