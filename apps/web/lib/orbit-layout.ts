import type { OrbitData, OrbitVenture } from "@orbit/db"

/**
 * How a venture sits in the orbit. Radius is recency: the ring is how long
 * since you last touched it, and the position inside the ring is how far into
 * that window. Size is momentum over the last 90 days. A halo marks a venture
 * that had real momentum and has since gone quiet. Every input is a ledger
 * count; nothing here is judged by a model.
 */

export type Ring = "week" | "month" | "quarter" | "drifting"

export const RINGS: Ring[] = ["week", "month", "quarter", "drifting"]

/** Ring band edges as a fraction of the usable radius, as in Arlo's orbit. */
export const BANDS: Record<Ring, [number, number]> = {
  week: [0.2, 0.34],
  month: [0.44, 0.58],
  quarter: [0.66, 0.8],
  drifting: [0.88, 0.98],
}

/** The day range each ring covers; drift is the position inside it. */
const SPANS: Record<Ring, [number, number]> = {
  week: [0, 7],
  month: [7, 30],
  quarter: [30, 90],
  drifting: [90, 365],
}

/** Silence that turns momentum into a halo. */
export const QUIET_AFTER_DAYS = 14
/** Momentum worth noticing when it stops. */
export const QUIET_MIN_EVENTS_90D = 5

export interface PlacedVenture {
  id: string
  name: string
  initials: string
  status: OrbitVenture["status"]
  ring: Ring
  /** 0 at the inner edge of the ring, 1 at the outer. */
  drift: number
  r: number
  quiet: boolean
  days_since: number | null
  age: string
  events_7d: number
  events_30d: number
  events_90d: number
  events_total: number
  first_ts: string | null
  last_ts: string | null
  recent: Array<{ event_id: string; type: string; title: string | null; age: string }>
}

const DAY = 86_400_000

export function daysSince(ts: string | null, now: Date): number | null {
  return ts === null ? null : Math.max(0, (now.getTime() - new Date(ts).getTime()) / DAY)
}

export function ringFor(days: number | null): Ring {
  if (days === null || days > 90) return "drifting"
  if (days > 30) return "quarter"
  if (days > 7) return "month"
  return "week"
}

export function driftFor(ring: Ring, days: number | null): number {
  if (days === null) return 1
  const [lo, hi] = SPANS[ring]
  return Math.min(1, Math.max(0, (days - lo) / (hi - lo)))
}

/**
 * Disc size from 90-day activity, log scale with a cap, as Arlo sizes people:
 * linear would let one 600-commit month swallow its ring. The floor of 10
 * keeps every disc above the 9px gate where two initials stay legible.
 */
export function radiusFor(events90: number): number {
  return 10 + Math.min(12, Math.log2(events90 + 1) * 2.2)
}

export function isQuiet(days: number | null, events90: number): boolean {
  return days !== null && days >= QUIET_AFTER_DAYS && events90 >= QUIET_MIN_EVENTS_90D
}

export function initials(name: string): string {
  const words = name.trim().split(/[\s-]+/).filter(Boolean)
  if (words.length >= 2) return (words[0]![0]! + words[1]![0]!).toUpperCase()
  return (words[0] ?? "?").slice(0, 2).toUpperCase()
}

export function age(days: number | null): string {
  if (days === null) return "never"
  if (days < 1 / 24) return "just now"
  if (days < 1) return `${Math.round(days * 24)}h ago`
  if (days < 2) return "yesterday"
  if (days < 14) return `${Math.floor(days)} days ago`
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`
  if (days < 365) return `${Math.floor(days / 30)} months ago`
  const y = Math.floor(days / 365)
  return y === 1 ? "a year ago" : `${y} years ago`
}

export function place(data: OrbitData): PlacedVenture[] {
  const now = new Date(data.now)
  return data.ventures.map((v) => {
    const d = daysSince(v.last_ts, now)
    const ring = ringFor(d)
    return {
      id: v.id,
      name: v.name,
      initials: initials(v.name),
      status: v.status,
      ring,
      drift: driftFor(ring, d),
      r: radiusFor(v.events_90d),
      quiet: isQuiet(d, v.events_90d),
      days_since: d,
      age: age(d),
      events_7d: v.events_7d,
      events_30d: v.events_30d,
      events_90d: v.events_90d,
      events_total: v.events_total,
      first_ts: v.first_ts,
      last_ts: v.last_ts,
      recent: v.recent.map((e) => ({
        event_id: e.event_id,
        type: e.type,
        title: e.title,
        age: age(daysSince(e.ts, now)),
      })),
    }
  })
}

function list(names: string[]): string {
  if (names.length <= 1) return names.join("")
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
}

/**
 * The one sentence at the top of the page (Dayline: one sentence first). It
 * states counts from the ledger and names ventures; it never characterises
 * them. `hot` is the phrase the accent picks out.
 */
export function headline(placed: PlacedVenture[]): { before: string; hot: string; after: string } {
  if (placed.every((v) => v.last_ts === null)) {
    return { before: "The orbit is empty until the ledger has something in it. Run ", hot: "orbit run all", after: "." }
  }
  const week = placed.filter((v) => v.ring === "week").sort((a, b) => b.events_7d - a.events_7d)
  const quiet = placed.filter((v) => v.quiet).map((v) => v.name)
  const tail = quiet.length
    ? ` ${list(quiet.slice(0, 2))}${quiet.length > 2 ? ` and ${quiet.length - 2} more` : ""} ${quiet.length === 1 ? "has" : "have"} gone quiet.`
    : ""
  if (week.length === 0) {
    return { before: "Nothing moved this week.", hot: "", after: tail }
  }
  const lead = week[0]!.name
  const n = week.length
  return {
    before: `This week you moved ${n === 1 ? "one venture" : `${n} ventures`}, `,
    hot: n === 1 ? lead : `${lead} most`,
    after: `.${tail}`,
  }
}
