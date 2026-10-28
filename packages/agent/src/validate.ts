import { Briefing, DigResult, type RawBriefing, type RawDig, type ValidBriefing, type ValidDig, type ValidSource } from "./schema.ts"

// The guarantee behind the venture page: nothing the model wrote reaches it unless code
// can tie it to something a tool actually returned in this run. The validator never
// reads the database; the caller hands it the run's recorded outputs and the ids code
// knows about. It never throws: bad input becomes an empty briefing and a reason.

export interface ValidationContext {
  /** Observation id to recorded output (the text after the "[obs:<id>] " prefix). */
  observations: Map<string, string>
  /** Lane ids computed by code. */
  laneIds: Set<string>
  /** Thread ids seen in this run's Gmail observations. */
  threadIds: Set<string>
  /** Venture ids from ventures.yml. */
  ventureIds: Set<string>
  /** Folders claimed by ventures in ventures.yml. */
  folders: Set<string>
  /** Ids of the open agent issues the model was shown; anything else it returns is new. */
  issueIds: Set<string>
}

export interface ValidationReport {
  /** Sentences and items examined. */
  checked: number
  /** Sentences and items removed. */
  dropped: number
  /** Sources kept but marked unverified because their quote was not found. */
  downgraded: number
  /** Observation ids the model cited that this run never recorded, each once. */
  ids_rejected: string[]
  reasons: string[]
}

// Shorter quotes ("the", "ok", "2026") turn up in almost any output, so they prove nothing.
const MIN_QUOTE_CHARS = 8
const HEADLINE_MAX_CHARS = 110

const OBS_PREFIX = /^\s*\[obs:[^\]]*\]\s*/

export function emptyBriefing(): ValidBriefing {
  return {
    headline: { text: "", hot: "", waiting_count: 0, sources: [] },
    paragraph: [],
    waiting_on_you: [],
    lanes: [],
    inbox: [],
    left_off: null,
    traffic: null,
    grouping_suggestions: [],
  }
}

export function validateBriefing(raw: unknown, ctx: ValidationContext): { valid: ValidBriefing; report: ValidationReport } {
  const report: ValidationReport = { checked: 0, dropped: 0, downgraded: 0, ids_rejected: [], reasons: [] }
  try {
    const parsed = Briefing.safeParse(typeof raw === "string" ? parseJson(raw) : raw)
    if (!parsed.success) {
      const first = parsed.error.issues[0]
      const where = first ? `${first.path.join(".") || "(root)"}: ${first.message}` : "unknown"
      report.reasons.push(`schema: briefing rejected (${where})`)
      return { valid: emptyBriefing(), report }
    }
    return { valid: check(parsed.data, ctx, report), report }
  } catch (err) {
    // Not expected, but a page with nothing on it beats a page with something unchecked.
    const reason = `schema: validator failed (${err instanceof Error ? err.message : String(err)})`
    return { valid: emptyBriefing(), report: { checked: 0, dropped: 0, downgraded: 0, ids_rejected: [], reasons: [reason] } }
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

type RawSources = RawBriefing["paragraph"][number]["sources"]

/**
 * The one citation check, shared by briefings and Digs. verify returns an item's sources
 * with verification marked, or null when none verified and the item has to go; every id
 * the run never recorded lands in `rejected` once.
 */
function verifier(observations: Map<string, string>, report: ValidationReport) {
  const rejected = new Set<string>()
  const verify = (label: string, sources: RawSources): ValidSource[] | null => {
    report.checked++
    const out: ValidSource[] = []
    for (const s of sources) {
      const output = observations.get(s.observation_id)
      if (output === undefined) {
        if (!rejected.has(s.observation_id)) {
          rejected.add(s.observation_id)
          report.reasons.push(`${label}: cites ${s.observation_id}, which this run never recorded`)
        }
        continue
      }
      // The model sometimes copies the tool result's id prefix along with the text; it is
      // not part of what was recorded.
      const quote = s.quote.replace(OBS_PREFIX, "")
      const verified = quoteFound(quote, output)
      if (!verified) {
        report.downgraded++
        report.reasons.push(`${label}: quote not found in ${s.observation_id}`)
      }
      out.push({ observation_id: s.observation_id, quote, verified })
    }
    if (out.some((s) => s.verified)) return out
    report.dropped++
    report.reasons.push(`${label}: dropped, no verified source`)
    return null
  }
  return { verify, rejected }
}

function check(b: RawBriefing, ctx: ValidationContext, report: ValidationReport): ValidBriefing {
  const { verify, rejected } = verifier(ctx.observations, report)

  const reject = (label: string, why: string): null => {
    report.checked++
    report.dropped++
    report.reasons.push(`${label}: dropped, ${why}`)
    return null
  }

  const kept = <T>(items: Array<T | null>): T[] => items.filter((x): x is T => x !== null)

  const headlineSources = verify("headline", b.headline.sources)

  const paragraph = kept(
    b.paragraph.map((p, i) => {
      const sources = verify(`paragraph[${i}]`, p.sources)
      return sources && { text: tidy(p.text), sources }
    }),
  )

  const waiting_on_you = kept(
    b.waiting_on_you.map((w, i) => {
      const sources = verify(`waiting_on_you[${i}]`, w.sources)
      if (!sources) return null
      // Code issues issue ids. One the model made up, or a "facts:" id (those belong to
      // code alone and are never in the list), is not trusted: the item counts as new.
      let issue_id: string | null = null
      if (w.issue_id !== null) {
        if (!w.issue_id.startsWith("facts:") && ctx.issueIds.has(w.issue_id)) issue_id = w.issue_id
        else report.reasons.push(`waiting_on_you[${i}]: unknown issue_id ${w.issue_id}, treated as new`)
      }
      return { title: tidy(w.title), context: tidy(w.context), kind: w.kind, issue_id, sources }
    }),
  )

  const lanes = kept(
    b.lanes.map((l, i) => {
      const label = `lanes[${i}]`
      if (!ctx.laneIds.has(l.lane_id)) return reject(label, `unknown lane ${l.lane_id}`)
      const sources = verify(label, l.sources)
      if (!sources) return null
      const lane: ValidBriefing["lanes"][number] = { lane_id: l.lane_id, headline: tidy(l.headline), story: tidy(l.story), sources }
      if (l.waiting !== undefined) lane.waiting = tidy(l.waiting)
      return lane
    }),
  )

  const inbox = kept(
    b.inbox.map((t, i) => {
      const label = `inbox[${i}]`
      if (!ctx.threadIds.has(t.thread_id)) return reject(label, `thread ${t.thread_id} not in any recorded Gmail read`)
      const sources = verify(label, t.sources)
      return sources && { thread_id: t.thread_id, why: tidy(t.why), sources }
    }),
  )

  // What was done carries the entry: a "next" with nothing verified under it goes, but
  // a next line alone, with no recap of where things stopped, says too little to show.
  let left_off: ValidBriefing["left_off"] = null
  if (b.left_off) {
    const did = verify("left_off.did", b.left_off.did.sources)
    const nextSources = b.left_off.next ? verify("left_off.next", b.left_off.next.sources) : null
    if (did) {
      left_off = {
        did: { text: tidy(b.left_off.did.text), sources: did },
        next: b.left_off.next && nextSources ? { text: tidy(b.left_off.next.text), sources: nextSources } : null,
      }
    } else if (nextSources) {
      report.dropped++
      report.reasons.push("left_off.next: dropped with left_off.did")
    }
  }

  let traffic: ValidBriefing["traffic"] = null
  if (b.traffic) {
    const sources = verify("traffic", b.traffic.sources)
    if (sources) traffic = { text: tidy(b.traffic.text), sources }
  }

  const grouping_suggestions = kept(
    b.grouping_suggestions.map((g, i) => {
      const label = `grouping_suggestions[${i}]`
      if (!ctx.ventureIds.has(g.venture)) return reject(label, `unknown venture ${g.venture}`)
      if (!ctx.folders.has(g.folder)) return reject(label, `folder ${g.folder} is not one of the founder's ventures' folders`)
      const sources = verify(label, g.sources)
      return sources && { folder: g.folder, venture: g.venture, reason: tidy(g.reason), sources }
    }),
  )

  // An unsupported headline goes blank rather than away: the field is required and the
  // page falls back to its own wording. The count is ours either way.
  const text = headlineSources ? tidy(b.headline.text) : ""
  // The page sets the headline in its display face, where a long one turns into a block.
  // It is still the model's best sentence, so it stays; the report says it ran long.
  if (text.length > HEADLINE_MAX_CHARS) report.reasons.push(`headline: ${text.length} characters, longer than ${HEADLINE_MAX_CHARS}`)
  const hot = headlineSources ? tidy(b.headline.hot) : ""
  const headline: ValidBriefing["headline"] = {
    text,
    // The page highlights hot inside text; a phrase that is not there highlights nothing.
    hot: text.includes(hot) ? hot : "",
    waiting_count: waiting_on_you.length,
    sources: headlineSources ?? [],
  }

  report.ids_rejected = [...rejected]
  return { headline, paragraph, waiting_on_you, lanes, inbox, left_off, traffic, grouping_suggestions }
}

export function emptyDig(): ValidDig {
  return { status: "unclear", status_line: { text: "", sources: [] }, latest: [], next_step: null }
}

/**
 * A Dig, checked like a briefing against the observations of its own run only. A status
 * line that does not verify goes blank and the status becomes "unclear": a claim that
 * the issue is done or still open needs a source like anything else.
 */
/**
 * `issueObservationId` is the Dig's code-recorded issue observation: it can support a
 * paragraph, but not the status line alone, since it says what was seen before rather
 * than where the issue stands now.
 */
export function validateDig(
  raw: unknown,
  ctx: { observations: Map<string, string>; issueObservationId?: string },
): { valid: ValidDig; report: ValidationReport } {
  const report: ValidationReport = { checked: 0, dropped: 0, downgraded: 0, ids_rejected: [], reasons: [] }
  try {
    const parsed = DigResult.safeParse(typeof raw === "string" ? parseJson(raw) : raw)
    if (!parsed.success) {
      const first = parsed.error.issues[0]
      const where = first ? `${first.path.join(".") || "(root)"}: ${first.message}` : "unknown"
      report.reasons.push(`schema: dig rejected (${where})`)
      return { valid: emptyDig(), report }
    }
    return { valid: checkDig(parsed.data, ctx.observations, ctx.issueObservationId ?? null, report), report }
  } catch (err) {
    const reason = `schema: validator failed (${err instanceof Error ? err.message : String(err)})`
    return { valid: emptyDig(), report: { checked: 0, dropped: 0, downgraded: 0, ids_rejected: [], reasons: [reason] } }
  }
}

function checkDig(d: RawDig, observations: Map<string, string>, issueObs: string | null, report: ValidationReport): ValidDig {
  const { verify, rejected } = verifier(observations, report)
  let statusSources = verify("status_line", d.status_line.sources)
  if (statusSources && issueObs !== null && !statusSources.some((s) => s.verified && s.observation_id !== issueObs)) {
    report.dropped++
    report.reasons.push("status_line: dropped, cites only the issue record, which does not show where it stands now")
    statusSources = null
  }
  const latest: ValidDig["latest"] = []
  d.latest.forEach((p, i) => {
    const sources = verify(`latest[${i}]`, p.sources)
    if (sources) latest.push({ text: tidy(p.text), sources })
  })
  let next_step: ValidDig["next_step"] = null
  if (d.next_step) {
    const sources = verify("next_step", d.next_step.sources)
    if (sources) next_step = { text: tidy(d.next_step.text), sources }
  }
  report.ids_rejected = [...rejected]
  return {
    status: statusSources ? d.status : "unclear",
    status_line: statusSources ? { text: tidy(d.status_line.text), sources: statusSources } : { text: "", sources: [] },
    latest,
    next_step,
  }
}

const squash = (s: string): string => s.replace(/\s+/g, " ").trim()

/** Case-sensitive substring check, ignoring differences in whitespace. */
export function quoteFound(quote: string, output: string): boolean {
  const q = squash(quote)
  return q.length >= MIN_QUOTE_CHARS && squash(output).includes(q)
}

/** UI copy carries no em-dashes; a spaced dash reads as a comma, a bare one as a colon. */
export function tidy(text: string): string {
  return text.replace(/ [\u2014\u2013] /g, ", ").replace(/\s*\u2014\s*/g, ": ")
}
