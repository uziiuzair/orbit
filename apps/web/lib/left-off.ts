import type { ValidBriefing } from "@orbit/agent"

/**
 * The home page's "where you left off": one entry per venture the founder touched in the
 * last 36 hours, today included. When that window is empty (a weekend, a holiday) it
 * falls back to their last working day, so the panel still says where they stopped. The
 * times and the counts are the ledger's; the words are the venture's validated briefing,
 * and only a briefing written after the venture's last event speaks for it. Nothing here
 * is written by a model at read time.
 */

/** The window the panel covers. */
export const LEFT_OFF_HOURS = 36

export interface LeftOffEntry {
  id: string
  name: string
  last_ts: string
  events: number
  /**
   * brief: the briefing's own left_off. headline: a fresh briefing without one, so its
   * headline and first waiting item stand in. pending: no briefing has caught up yet.
   * failed: none has caught up, and the newest try did not work.
   */
  state: "brief" | "headline" | "pending" | "failed"
  did: string | null
  next: string | null
}

export interface LeftOff {
  /** The window in hours, or null when it was empty and `date` is the last working day. */
  hours: number | null
  /** The last working day; empty while `hours` is set. */
  date: string
  /** "Yesterday", a weekday inside the last week, or a full date; empty while `hours` is set. */
  label: string
  entries: LeftOffEntry[]
}

const DAY_MS = 86_400_000
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]

const noon = (date: string) => Date.parse(`${date}T12:00:00Z`)

/** Both dates are YYYY-MM-DD calendar days; `date` is before `today`. */
export function dayLabel(date: string, today: string): string {
  const back = Math.round((noon(today) - noon(date)) / DAY_MS)
  const d = new Date(noon(date))
  if (back === 1) return "Yesterday"
  if (back < 7) return WEEKDAYS[d.getUTCDay()]!
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`
}

/** The full date under the label, for the dateline. */
export function longDate(date: string): string {
  const d = new Date(noon(date))
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`
}

const NUMBERS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"]

/** "In the last 36 hours you moved across three ventures.", or the same for a named day. */
export function leftOffHeadline(label: string, count: number, hours: number | null = null): { before: string; hot: string; after: string } {
  const when = hours !== null ? `In the last ${hours} hours` : label === "Yesterday" ? "Yesterday" : `On ${label}`
  if (count === 1) return { before: `${when} you worked on `, hot: "one venture", after: "." }
  return { before: `${when} you moved across `, hot: `${NUMBERS[count] ?? count} ventures`, after: "." }
}

/** Which day `ts` fell on, in the machine's zone, as the panel says it beside a time. */
export function touchedDay(ts: string, now: Date = new Date()): string {
  const t = new Date(ts)
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const back = Math.round((midnight(now) - midnight(t)) / DAY_MS)
  if (back <= 0) return "today"
  if (back === 1) return "yesterday"
  return WEEKDAYS[t.getDay()]!
}

export function leftOffEntry(
  v: { id: string; name: string; last_ts: string; events: number },
  brief: { created_at: string; valid: ValidBriefing } | null,
  failed = false,
): LeftOffEntry {
  const base = { id: v.id, name: v.name, last_ts: v.last_ts, events: v.events }
  const waiting = { ...base, state: failed ? ("failed" as const) : ("pending" as const), did: null, next: null }
  // A briefing from before the day's last event is about an earlier day.
  if (!brief || Date.parse(brief.created_at) < Date.parse(v.last_ts)) return waiting
  const lo = brief.valid.left_off
  if (lo?.did.text) return { ...base, state: "brief", did: lo.did.text, next: lo.next?.text || null }
  const did = brief.valid.headline.text || null
  if (!did) return waiting
  return { ...base, state: "headline", did, next: brief.valid.waiting_on_you[0]?.title || null }
}
