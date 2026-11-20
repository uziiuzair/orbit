import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join } from "node:path"
import type { ValidBriefing, ValidDig, ValidSource, ValidationReport } from "@orbit/agent"
import { previewFix, ventureFolders, type FixPreview, type OpenTarget } from "@orbit/agent/fix"
import { renderHandoff } from "@orbit/agent/handoff"
import { factsIssueInputs } from "@orbit/agent/issues"
import {
  activityRibbons,
  dbPath,
  getIssue,
  issueDigs,
  issueHandoffs,
  issueSightings,
  expandHome,
  lastWorkingDay,
  recentWork,
  latestBrief,
  open,
  openReadonly,
  orbitHome,
  orbitData,
  recordIssues,
  type HandoffRow,
  type IssueRow,
  type ObservationRow,
  type OrbitData,
  type OrbitVenture,
} from "@orbit/db"
import {
  compareTraffic,
  computeLanes,
  propertyName,
  repoFolders,
  secretValues,
  sourceFor,
  type GaProperty,
  type LaneGraph,
  type TrafficComparison,
} from "@orbit/collectors"
import { globMatcher, loadVentures, unclaimedRepos, venturesPath, type VentureConfig } from "@orbit/attribute"
import { loadConfig, projectsRoot } from "@orbit/daemon/config"
import { suggestGaMapping } from "./ga-match.ts"
import { fixPreviewSentence, historyLines, median, type HistoryLine } from "./issue-view.ts"
import { factsToWaiting, mergeWaiting, sourceRefs, type SourceRef, type WaitingItem } from "./venture-view.ts"
import { place, type Ring } from "./orbit-layout.ts"
import { dayLabel, LEFT_OFF_HOURS, leftOffEntry, type LeftOff } from "./left-off.ts"
import { openWorktrees, ribbonLevels, rosterStatus, venturesError } from "./roster.ts"

/**
 * The UI's reads. Reads open the database read-only. The one write here is the
 * venture page's issue recording (recordFactsIssues): what git's facts showed is
 * written through open(), which migrates the database if it is behind, and a
 * failure there is logged, never thrown. Every other write the server makes goes
 * through the pipeline stages (lib/live.ts and app/ventures/actions.ts), the same
 * code `orbit run` uses, or the agent's own runs. A missing database or
 * ventures.yml is a state to explain, not an error to throw.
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

/** Calendar date in the machine's zone, which is the founder's: the server runs on their Mac. */
const localDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(d)

/**
 * Where the founder left off: the tracked ventures they touched in the last 36 hours, or
 * on their last working day when that window is empty, each with what its briefing says.
 * Null without a ledger or ventures.yml; `entries` empty when no tracked venture has any
 * recent activity.
 */
export function readLeftOff(now: Date = new Date()): LeftOff | VenturesError | null {
  const all = ventures()
  if (!all) return null
  if (isError(all)) return all
  const tracked = all.filter((v) => v.track)
  const names = new Map(tracked.map((v) => [v.id, v.name]))
  return withDb((db) => {
    const ventureIds = tracked.map((v) => v.id)
    const recent = recentWork(db, { now, hours: LEFT_OFF_HOURS, ventureIds })
    // Nothing in the window: fall back to the last day anything happened.
    const day = recent.length > 0 ? null : lastWorkingDay(db, { now, ventureIds })
    const touched = day ? day.ventures : recent
    if (touched.length === 0) return { hours: LEFT_OFF_HOURS, date: "", label: "", entries: [] }
    const entries = touched.map((d) => {
      const row = latestBrief(db, d.id)
      const valid = row ? parseBrief(row.valid_json) : null
      return leftOffEntry(
        { id: d.id, name: names.get(d.id) ?? d.id, last_ts: d.last_ts, events: d.events },
        row && valid ? { created_at: row.created_at, valid } : null,
        readRuns(db, d.id, row?.created_at ?? null).failed !== null,
      )
    })
    if (!day) return { hours: LEFT_OFF_HOURS, date: "", label: "", entries }
    return { hours: null, date: day.date, label: dayLabel(day.date, localDay(now)), entries }
  })
}

export interface VenturePage {
  venture: OrbitVenture
  config: VentureConfig | null
  graph: LaneGraph
  /** Null when the venture has no Google Analytics property mapped. */
  traffic: Traffic | null
  /** The agent's latest briefing, null until one has been prepared. */
  brief: Brief | null
  /** What the briefing runs are doing, for the status line. */
  runs: BriefRuns
  /** Git's facts, then the brief's items, each with the issue it is tracked as. */
  waiting: WaitingItem[]
  /** When Orbit last read the venture's repos for new commits; null if it never has. */
  checked_at: string | null
}

/** A validated briefing as stored, with the recorded reads it cites. */
export interface Brief {
  created_at: string
  valid: ValidBriefing
  report: ValidationReport
  /** Every observation the run recorded and kept, by id: what sources resolve against. */
  observations: Map<string, ObservationRow>
  reads: number
}

export interface BriefRuns {
  /** Start of the venture's run still marked running, if any. */
  running_since: string | null
  /** The newest run, when it failed or only partly verified after the brief was written. */
  failed: { at: string; error: string } | null
  /** Ledger events for this venture newer than the brief. */
  new_events: number
}

const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : [])

/**
 * The stored briefing, with every section present. It was validated before it
 * was written, but a row from an older shape must cost its missing sections,
 * not the page.
 */
function parseBrief(raw: string): ValidBriefing | null {
  let v: Partial<ValidBriefing>
  try {
    v = JSON.parse(raw) as Partial<ValidBriefing>
  } catch {
    return null
  }
  if (!v || typeof v !== "object") return null
  const h = v.headline
  return {
    headline: {
      text: typeof h?.text === "string" ? h.text : "",
      hot: typeof h?.hot === "string" ? h.hot : "",
      waiting_count: list(v.waiting_on_you).length,
      sources: list(h?.sources),
    },
    paragraph: list(v.paragraph),
    waiting_on_you: list(v.waiting_on_you),
    lanes: list(v.lanes),
    inbox: list(v.inbox),
    left_off: parseLeftOff(v.left_off),
    traffic: v.traffic && typeof v.traffic.text === "string" ? { text: v.traffic.text, sources: list(v.traffic.sources) } : null,
    grouping_suggestions: list(v.grouping_suggestions),
  }
}

/** Briefs from before left_off existed have none; a malformed one costs the entry its words. */
function parseLeftOff(raw: unknown): ValidBriefing["left_off"] {
  const lo = raw as ValidBriefing["left_off"] | undefined
  if (!lo || typeof lo.did?.text !== "string") return null
  const next = lo.next && typeof lo.next.text === "string" ? { text: lo.next.text, sources: list<ValidSource>(lo.next.sources) } : null
  return { did: { text: lo.did.text, sources: list<ValidSource>(lo.did.sources) }, next }
}

type Db = ReturnType<typeof openReadonly>

/** A brief's stored observation ids; a malformed row costs the sources' labels, never the page. */
function citedIds(raw: string): string[] {
  try {
    return list<unknown>(JSON.parse(raw)).filter((x): x is string => typeof x === "string")
  } catch {
    return []
  }
}

/** The observations a brief cites, by the ids it stored (its run is only a guess, see latestBrief). */
function citedObservations(db: Db, ids: string[]): Map<string, ObservationRow> {
  if (ids.length === 0) return new Map()
  const rows = db
    .prepare("SELECT * FROM observation WHERE id IN (SELECT value FROM json_each(?))")
    .all(JSON.stringify(ids)) as ObservationRow[]
  return new Map(rows.map((r) => [r.id, r]))
}

function readBrief(db: Db, id: string): Brief | null {
  const row = latestBrief(db, id)
  if (!row) return null
  const valid = parseBrief(row.valid_json)
  if (!valid) return null
  let report: ValidationReport = { checked: 0, dropped: 0, downgraded: 0, ids_rejected: [], reasons: [] }
  try {
    report = { ...report, ...(JSON.parse(row.report) as Partial<ValidationReport>) }
  } catch {
    // A report that does not parse costs the "based on" line, not the briefing.
  }
  const ids = citedIds(row.input_ids)
  return { created_at: row.created_at, valid, report, observations: citedObservations(db, ids), reads: ids.length }
}

/** The newest time the git collector read any of these repos, from sync_state. */
export function checkedAt(db: Db, folders: string[]): string | null {
  if (folders.length === 0) return null
  return (
    (db
      .prepare(`SELECT MAX(last_run_at) FROM sync_state WHERE source IN (${folders.map(() => "?").join(",")})`)
      .pluck()
      .get(...folders.map(sourceFor)) as string | null) ?? null
  )
}

function readRuns(db: Db, id: string, briefAt: string | null): BriefRuns {
  const running = db
    .prepare("SELECT started_at FROM agent_run WHERE venture_id = ? AND status = 'running' ORDER BY started_at DESC LIMIT 1")
    .pluck()
    .get(id) as string | undefined
  const last = db
    .prepare(
      "SELECT started_at, finished_at, status, error FROM agent_run WHERE venture_id = ? AND status != 'running' ORDER BY started_at DESC, id DESC LIMIT 1"
    )
    .get(id) as { started_at: string; finished_at: string | null; status: string; error: string | null } | undefined
  const failed =
    last && (last.status === "failed" || last.status === "partial") && (briefAt === null || last.started_at > briefAt)
      ? { at: last.finished_at ?? last.started_at, error: last.error ?? `the run ended ${last.status}` }
      : null
  const new_events = briefAt
    ? (db
        .prepare(
          `SELECT COUNT(*) FROM events e
           JOIN event_ventures ev ON ev.event_id = e.event_id AND ev.superseded_by IS NULL
           WHERE ev.venture_id = ? AND e.ts > ?`
        )
        .pluck()
        .get(id, briefAt) as number)
    : 0
  return { running_since: running ?? null, failed, new_events }
}

/**
 * Everything the venture page shows. The lane graph is read from git on each
 * request rather than stored: computeLanes keeps each repo's answer until its
 * git state changes, so a refresh with nothing new costs stat calls, and a
 * stored copy would lag the worktrees the founder is committing in. A venture
 * with no folders, or folders with no repo, gets an empty graph. The facts
 * read here are recorded as issues, so each waiting item has a history.
 */
export function readVenturePage(id: string): VenturePage | VenturesError | null {
  const all = ventures()
  if (all && isError(all)) return all
  const config = all?.find((v) => v.id === id) ?? null
  const found = withDb((db) => {
    const venture = orbitData(db, { recentPerVenture: 0 }).ventures.find((v) => v.id === id) ?? null
    if (!venture) return null
    const brief = readBrief(db, id)
    return {
      venture,
      traffic: config?.ga_properties.length ? readTraffic(db, id) : null,
      brief,
      runs: readRuns(db, id, brief?.created_at ?? null),
      checked_at: checkedAt(db, config ? repoFolders(config.folders) : []),
    }
  })
  if (!found) return null
  const now = new Date()
  const graph = computeLanes(config ? repoFolders(config.folders) : [], now)
  const facts = factsToWaiting(graph.facts)
  const factIds = recordFactsIssues(id, facts, now)
  const waiting = mergeWaiting(facts, found.brief?.valid.waiting_on_you ?? [], found.brief?.observations ?? new Map(), factIds)
  return { ...found, config, graph, waiting }
}

/**
 * The page's one write: what git's facts showed, through a connection opened
 * and closed for it. Returns the issue id recorded for each item, in order, or
 * none when the write failed. Tracking is a side record; a failure here is
 * logged and never costs the page.
 */
function recordFactsIssues(ventureId: string, facts: WaitingItem[], now: Date): string[] {
  try {
    const db = open()
    try {
      return recordIssues(db, { ventureId, now, source: "facts", facts: factsIssueInputs(ventureId, facts), agent: null }).facts
    } finally {
      db.close()
    }
  } catch (e) {
    console.error(`orbit: could not record waiting items for ${ventureId}: ${e instanceof Error ? e.message : String(e)}`)
    return []
  }
}

/** One Dig as the panel shows it: the validated result, its sources resolved. */
export interface DigView {
  at: string
  valid: ValidDig
  refs: { status_line: SourceRef[]; latest: SourceRef[][]; next_step: SourceRef[] }
}

/** Everything an issue's panel shows. */
export interface IssueView {
  issue: IssueRow
  /** The latest sighting's context and what it cited. */
  context: string
  sources: SourceRef[]
  history: HistoryLine[]
  /** Newest first. */
  digs: DigView[]
  /** Newest first. */
  handoffs: HandoffRow[]
  /** The venture's folders a Fix can open in. */
  folders: string[]
  fixPlan: {
    target: OpenTarget
    sentence: string
    hint: string | null
    /** The folder Fix opens in; null when the founder has to pick one of `folders`. */
    repo: string | null
    /** The sentence for each folder, for the picker. */
    sentences: Record<string, string>
    /** The hand-off brief Fix would write now, for reading first; never written here. */
    brief: string | null
    /** Folders where Fix first opens Claude Code once to accept trust, sending no brief. */
    trustFirst: string[]
  }
  /** Median cost of recent Dig runs, null until there are three. */
  digCost: number | null
  /** The issue's latest Dig run when it did not finish and no Dig has landed since. */
  digFailure: { at: string; error: string } | null
}

const DIG_COST_SAMPLE = 20

/** A sighting's stored sources: facts store code-built refs, briefings store cited observations. */
function storedRefs(raw: string, obs: Map<string, ObservationRow>): SourceRef[] {
  let list: unknown[]
  try {
    const v: unknown = JSON.parse(raw)
    list = Array.isArray(v) ? v : []
  } catch {
    return []
  }
  const cited: ValidSource[] = []
  const refs: SourceRef[] = []
  for (const s of list) {
    if (!s || typeof s !== "object") continue
    const o = s as Record<string, unknown>
    if (typeof o.observation_id === "string") {
      cited.push({ observation_id: o.observation_id, quote: typeof o.quote === "string" ? o.quote : "", verified: o.verified === true })
    } else if (typeof o.label === "string") {
      // Facts refs are built by code from git; only a code-built link is kept, and facts carry none.
      refs.push({ label: o.label, href: null, quote: typeof o.quote === "string" ? o.quote : null })
    }
  }
  return [...refs, ...sourceRefs(cited, obs)]
}

function parseDig(raw: string): ValidDig | null {
  try {
    const v = JSON.parse(raw) as Partial<ValidDig>
    if (!v || typeof v !== "object" || typeof v.status_line?.text !== "string") return null
    return {
      status: v.status === "open" || v.status === "looks_done" ? v.status : "unclear",
      status_line: { text: v.status_line.text, sources: list(v.status_line.sources) },
      latest: list<ValidDig["latest"][number]>(v.latest).filter((p) => typeof p?.text === "string"),
      next_step: v.next_step && typeof v.next_step.text === "string" ? { text: v.next_step.text, sources: list(v.next_step.sources) } : null,
    }
  } catch {
    return null
  }
}

/** Every observation id a stored source list cites. */
function observationIds(sources: unknown[]): string[] {
  return sources.flatMap((s) => {
    const id = (s as { observation_id?: unknown } | null)?.observation_id
    return typeof id === "string" ? [id] : []
  })
}

/**
 * One issue's panel: its history, Digs and hand-offs, and where a Fix would open now.
 * Null for an issue Orbit does not know or that belongs to another venture. Reads only:
 * the Fix plan is a preview (no brief file, no hand-off row), and the brief shown under
 * it is rendered in memory with secrets redacted, as Fix itself would.
 */
export function readIssue(ventureId: string, issueId: string): IssueView | null {
  const all = ventures()
  if (!all || isError(all)) return null
  const venture = all.find((v) => v.id === ventureId)
  if (!venture) return null
  const read = withDb((db) => {
    const issue = getIssue(db, issueId)
    if (!issue || issue.venture_id !== ventureId) return null
    const sightings = issueSightings(db, issueId)
    const rawDigs = issueDigs(db, issueId).flatMap((d) => {
      const valid = parseDig(d.valid_json)
      return valid ? [{ at: d.created_at, valid }] : []
    })
    const ids = [
      ...sightings.flatMap((s) => {
        try {
          return observationIds(list(JSON.parse(s.sources)))
        } catch {
          return []
        }
      }),
      ...rawDigs.flatMap(({ valid }) =>
        observationIds([...valid.status_line.sources, ...valid.latest.flatMap((p) => p.sources), ...(valid.next_step?.sources ?? [])]),
      ),
    ]
    const costs = db
      .prepare("SELECT cost_usd FROM agent_run WHERE trigger = 'dig' AND cost_usd IS NOT NULL ORDER BY started_at DESC LIMIT ?")
      .pluck()
      .all(DIG_COST_SAMPLE) as number[]
    return { issue, sightings, rawDigs, handoffs: issueHandoffs(db, issueId), obs: citedObservations(db, ids), costs, lastRun: lastDigRun(db, ventureId, issueId) }
  })
  if (!read) return null
  const { issue, sightings, rawDigs, handoffs, obs, costs, lastRun } = read
  const newestDig = rawDigs[0]?.at ?? null
  const digFailure =
    lastRun && lastRun.status !== "ok" && (newestDig === null || lastRun.at > newestDig)
      ? { at: lastRun.at, error: lastRun.error ?? `the run ended ${lastRun.status}` }
      : null
  const refs = (raw: string) => storedRefs(raw, obs)
  const digs: DigView[] = rawDigs.map(({ at, valid }) => ({
    at,
    valid,
    refs: {
      status_line: sourceRefs(valid.status_line.sources, obs),
      latest: valid.latest.map((p) => sourceRefs(p.sources, obs)),
      next_step: valid.next_step ? sourceRefs(valid.next_step.sources, obs) : [],
    },
  }))

  const preview = safePreview(issue, venture)
  const sentences = Object.fromEntries(
    Object.entries(preview.places).map(([folder, place]) => [folder, fixPreviewSentence(preview.target, place)]),
  )
  const shown = preview.failed ? null : (preview.repo ?? preview.folders[0] ?? null)
  const latest = sightings[0]
  let brief: string | null = null
  if (shown) {
    try {
      brief = renderHandoff(
        {
          venture: { id: venture.id, name: venture.name },
          issue,
          context: latest?.context ?? "",
          sightings,
          dig: rawDigs[0]?.valid ?? null,
          digAt: rawDigs[0]?.at ?? null,
          repoPath: shown,
          inPlace: issue.origin === "facts",
        },
        secretValues(),
      )
    } catch {
      // A brief that will not render costs the preview, not the panel.
    }
  }
  return {
    issue,
    context: latest?.context ?? "",
    sources: latest ? refs(latest.sources) : [],
    history: historyLines(issue, sightings, rawDigs, handoffs, refs),
    digs,
    handoffs,
    folders: preview.folders,
    fixPlan: {
      target: preview.target,
      // Only for a folder Fix has chosen: while the founder still has to pick, no
      // folder's sentence stands for the plan (the panel shows each one on pick).
      sentence: preview.failed ?? (preview.repo ? (sentences[preview.repo] ?? "") : ""),
      hint: preview.hint,
      repo: preview.repo,
      sentences,
      brief,
      trustFirst: Object.entries(preview.places).flatMap(([folder, place]) => (place.trustFirst ? [folder] : [])),
    },
    digCost: median(costs),
    digFailure,
  }
}

/**
 * The issue's newest finished Dig run, found by the issue observation every Dig records
 * first (input {"issue": <id>}). A run still going is left out: the panel shows its
 * progress from the queue instead.
 */
function lastDigRun(db: Db, ventureId: string, issueId: string): { status: string; error: string | null; at: string } | null {
  const row = db
    .prepare(
      `SELECT r.status, r.error, COALESCE(r.finished_at, r.started_at) at FROM agent_run r
       JOIN observation o ON o.run_id = r.id AND o.tool = 'issue'
       WHERE r.trigger = 'dig' AND r.venture_id = ? AND r.status != 'running' AND json_extract(o.input, '$.issue') = ?
       ORDER BY r.started_at DESC, r.id DESC LIMIT 1`,
    )
    .get(ventureId, issueId) as { status: string; error: string | null; at: string } | undefined
  return row ?? null
}

/**
 * Where a Fix would open, or, when that cannot be worked out (a config that does not
 * parse, a repo git cannot read), a copy plan and the sentence saying so: the panel
 * still opens and Fix can still be tried. `failed` is that sentence.
 */
function safePreview(issue: IssueRow, venture: VentureConfig): FixPreview & { failed: string | null } {
  try {
    return { ...previewFix(issue, venture), failed: null }
  } catch (e) {
    console.error(`orbit: could not preview Fix for ${issue.id}: ${e instanceof Error ? e.message : String(e)}`)
    let folders: string[] = []
    try {
      folders = ventureFolders(venture)
    } catch {
      // No folders to offer; Fix picks its own when clicked.
    }
    return {
      target: "copy",
      hint: null,
      folders,
      repo: null,
      places: {},
      failed: "Orbit could not work out where Fix would open. Fix can still be tried, and will say what went wrong.",
    }
  }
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
function readTraffic(db: Db, id: string): Traffic {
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
  /** When the last collect finished: how fresh every row is. Null before the first one. */
  checked_at: string | null
  /** Where unclaimed repos are looked for; null when the founder has set no projects root. */
  root: string | null
  rows: RosterRow[]
  unclaimed: string[]
  /** Null when Google Analytics has no property list yet. */
  ga: GaRow[] | null
  /** The one grouping the agent proposes that the founder has not dismissed, if any. */
  grouping: Grouping | null
}

/** A folder the agent thinks belongs to another venture, with what it read to think so. */
export interface Grouping {
  /** The folder as ventures.yml writes it in `from`, so accepting moves that entry. */
  folder: string
  from: string
  from_name: string
  to: string
  to_name: string
  reason: string
  sources: SourceRef[]
}

const dismissedPath = () => join(orbitHome(), "dismissed.json")

export const groupingKey = (folder: string, to: string) => `${folder} -> ${to}`

/** Grouping suggestions the founder dismissed, as groupingKey strings. */
export function readDismissed(): Set<string> {
  try {
    const raw = JSON.parse(readFileSync(dismissedPath(), "utf8")) as { grouping?: unknown }
    return new Set(Array.isArray(raw.grouping) ? raw.grouping.filter((x): x is string => typeof x === "string") : [])
  } catch {
    return new Set()
  }
}

/**
 * The first suggestion, across every venture's latest brief, that still makes
 * sense against ventures.yml as it is now: the folder is still claimed by a
 * venture other than the one proposed, and the founder has not dismissed it.
 */
function pickGrouping(db: Db, config: VentureConfig[]): Grouping | null {
  const dismissed = readDismissed()
  const byId = new Map(config.map((v) => [v.id, v]))
  for (const v of config) {
    const row = latestBrief(db, v.id)
    const brief = row && parseBrief(row.valid_json)
    if (!row || !brief) continue
    for (const g of brief.grouping_suggestions) {
      const to = byId.get(g.venture)
      const from = config.find((c) => c.id !== g.venture && repoFolders(c.folders).includes(g.folder))
      if (!to || !from) continue
      // The literal entry when one expands to this folder; otherwise a glob covers it.
      const folder = from.folders.find((f) => expandHome(f) === g.folder) ?? g.folder
      if (dismissed.has(groupingKey(folder, to.id))) continue
      return {
        folder,
        from: from.id,
        from_name: from.name,
        to: to.id,
        to_name: to.name,
        reason: g.reason,
        sources: sourceRefs(g.sources, citedObservations(db, citedIds(row.input_ids))),
      }
    }
  }
  return null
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
 * `waiting` is what the venture page lists: git's facts merged with the
 * latest brief's items. Open
 * worktrees come from the lane graph, which computeLanes caches per repo until
 * its git state changes, so the 30 s refresh costs stat calls, not git runs.
 */
export function readRoster(): RosterView | VenturesError | null {
  const config = ventures()
  if (!config || isError(config)) return config
  const now = new Date()
  const ledger =
    withDb((db) => ({
      data: orbitData(db, { now, recentPerVenture: 0 }),
      ribbons: activityRibbons(db, now),
      waiting: new Map(
        config.filter((v) => v.track).map((v) => {
          const row = latestBrief(db, v.id)
          return [v.id, (row && parseBrief(row.valid_json)?.waiting_on_you) || []] as const
        })
      ),
      grouping: pickGrouping(db, config),
    })) ?? null
  const placed = new Map(ledger ? place(ledger.data).map((p) => [p.id, p]) : [])
  const ribbons = config.map((v) => ledger?.ribbons.get(v.id) ?? new Array<number>(26).fill(0))
  const levels = ribbonLevels(ribbons)

  const rows = config.map((v, i): RosterRow => {
    const p = placed.get(v.id)
    const days = p?.days_since ?? null
    const quiet = p?.quiet ?? false
    // Only tracked rows say anything but "not tracked", so only they pay for git.
    // The count is the venture page's own: git's facts plus the brief's items.
    const graph = v.track ? computeLanes(repoFolders(v.folders), now) : null
    const waiting = graph ? mergeWaiting(factsToWaiting(graph.facts), ledger?.waiting.get(v.id) ?? [], new Map()).length : 0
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
      status: rosterStatus({
        track: v.track,
        quiet,
        days_since: days,
        waiting,
        open_worktrees: graph ? openWorktrees(graph) : 0,
      }),
    }
  })
  // Sorted by activity alone, tracked or not, so flipping a switch never moves
  // the row out from under the pointer.
  rows.sort((a, b) => (b.last_ts ?? "").localeCompare(a.last_ts ?? "") || a.name.localeCompare(b.name))

  const root = projectsRoot(loadConfig())
  const properties = readGaProperties()
  return {
    now: now.toISOString(),
    checked_at: ledger?.data.ledger.last_collect?.finished_at ?? null,
    root,
    rows,
    unclaimed: root === null ? [] : unclaimedRepos(root, config),
    ga: properties && gaRows(properties, config),
    grouping: ledger?.grouping ?? null,
  }
}
