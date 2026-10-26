import type { VentureConfig } from "@orbit/attribute"
import type { GaProperty, TrafficComparison } from "@orbit/collectors"

/**
 * Which Google Analytics property looks like which venture, offered on the
 * Ventures page for the founder to confirm. Only a guess: nothing is written
 * to ventures.yml until the founder confirms it.
 */

/** A property's site as a bare host: no scheme, no path, no `www.`. */
function host(website: string): string | null {
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(website) ? website : `https://${website}`)
    return url.hostname.toLowerCase().replace(/^www\./, "") || null
  } catch {
    return null
  }
}

const bare = (domain: string) => domain.trim().toLowerCase().replace(/^www\./, "")

/**
 * The venture a host belongs to: a listed domain (or a subdomain of one, the
 * longest domain winning), else a venture id that appears in the host. The id
 * fallback is weaker, so it is only tried when no domain matched.
 */
function ventureFor(h: string, ventures: VentureConfig[]): string | null {
  let best: { id: string; len: number } | null = null
  for (const v of ventures) {
    for (const d of v.domains.map(bare)) {
      if ((h === d || h.endsWith(`.${d}`)) && (!best || d.length > best.len)) best = { id: v.id, len: d.length }
    }
  }
  if (best) return best.id
  for (const v of ventures) {
    if (h.includes(v.id) && (!best || v.id.length > best.len)) best = { id: v.id, len: v.id.length }
  }
  return best?.id ?? null
}

/** Venture id to the property ids that look like it. Unmatched properties map nowhere. */
export function suggestGaMapping(properties: GaProperty[], ventures: VentureConfig[]): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const p of properties) {
    const h = p.website ? host(p.website) : null
    const id = h ? ventureFor(h, ventures) : null
    if (!id) continue
    out.set(id, [...(out.get(id) ?? []), p.id])
  }
  return out
}

/** The traffic block's words until the agent phrases them; code says only what the numbers say. */
export function trafficSentence(c: TrafficComparison): string {
  if (c.last7 === 0) return "No visitors last week."
  if (c.change_pct === null) return `${c.last7.toLocaleString("en")} visitors last week, none the week before.`
  if (c.change_pct === 0) return "Visitors flat week on week."
  return `Visitors ${c.change_pct > 0 ? "up" : "down"} ${Math.abs(c.change_pct)}% week on week.`
}
