import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { orbitHome, outDir, rfc3339, upsertSnapshots, type SnapshotInput } from "@orbit/db"
import { accessToken } from "./ga-auth.ts"
import type { CollectResult, RunContext } from "./types.ts"

/**
 * Google Analytics 4 traffic (docs/04). Two reads per property: 90 days of
 * daily active users, and landing pages for the last 7 days against the 7
 * before. Read-only scope; the token comes from ga-auth.
 */

const ADMIN = "https://analyticsadmin.googleapis.com/v1beta"
const DATA = "https://analyticsdata.googleapis.com/v1beta"
const DAYS = 90
const TOP_PAGES = 5

export interface GaProperty {
  id: string
  name: string
  website: string | null
}

export interface TrafficComparison {
  last7: number
  prev7: number
  change_pct: number | null
  top_pages: Array<{ path: string; last7: number; prev7: number }>
}

class GaHttpError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`)
  }
}

/** Only the status is kept: error bodies can echo account details. */
async function getJson<T>(url: string, token: string, fetchImpl: typeof fetch, body?: unknown): Promise<T> {
  const res = await fetchImpl(url, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  if (!res.ok) throw new GaHttpError(res.status)
  return (await res.json()) as T
}

/** `123` and `properties/123` both mean the same property. */
export function propertyName(id: string): string {
  return id.startsWith("properties/") ? id : `properties/${id}`
}

interface AccountSummaries {
  accountSummaries?: Array<{ propertySummaries?: Array<{ property: string; displayName?: string }> }>
  nextPageToken?: string
}

interface DataStreams {
  dataStreams?: Array<{ webStreamData?: { defaultUri?: string } }>
}

/**
 * Every property the account can read, with the first web stream's URL as its website.
 * `raw` sees each response before anything is read from it, so a caller can keep it.
 */
export async function listProperties(
  token: string,
  fetchImpl: typeof fetch = fetch,
  raw: (url: string, body: unknown) => void = () => {},
): Promise<GaProperty[]> {
  const found: Array<{ id: string; name: string }> = []
  let page: string | undefined
  do {
    const q = new URLSearchParams({ pageSize: "200", ...(page ? { pageToken: page } : {}) })
    const url = `${ADMIN}/accountSummaries?${q}`
    const r = await getJson<AccountSummaries>(url, token, fetchImpl)
    raw(url, r)
    for (const a of r.accountSummaries ?? []) {
      for (const p of a.propertySummaries ?? []) found.push({ id: p.property, name: p.displayName ?? p.property })
    }
    page = r.nextPageToken || undefined
  } while (page)

  const out: GaProperty[] = []
  for (const p of found) {
    let website: string | null = null
    try {
      const url = `${ADMIN}/${p.id}/dataStreams`
      const s = await getJson<DataStreams>(url, token, fetchImpl)
      raw(url, s)
      website = s.dataStreams?.find((d) => d.webStreamData?.defaultUri)?.webStreamData?.defaultUri ?? null
    } catch {
      // A property whose streams cannot be read is still worth listing.
    }
    out.push({ id: p.id, name: p.name, website })
  }
  return out
}

const DAY_MS = 86_400_000

/**
 * Weeks are calendar days ending at `end` (default: the newest day present).
 * GA omits days with no activity, so missing days count as 0 rather than
 * letting the window stretch back over older rows.
 */
export function compareTraffic(
  daily: Array<{ date: string; users: number }>,
  pages: Array<{ path: string; last7: number; prev7: number }>,
  end?: string
): TrafficComparison {
  const byDate = new Map<string, number>()
  for (const d of daily) byDate.set(d.date, (byDate.get(d.date) ?? 0) + d.users)
  const newest = [...byDate.keys()].sort().pop()
  const last = [end, newest].filter((x): x is string => !!x).sort().pop()
  let last7 = 0
  let prev7 = 0
  if (last) {
    const t = Date.parse(last)
    for (let i = 0; i < 14; i++) {
      const users = byDate.get(new Date(t - i * DAY_MS).toISOString().slice(0, 10)) ?? 0
      if (i < 7) last7 += users
      else prev7 += users
    }
  }
  return {
    last7,
    prev7,
    change_pct: prev7 === 0 ? null : Math.round(((last7 - prev7) / prev7) * 100),
    top_pages: [...pages].sort((a, b) => b.last7 - a.last7).slice(0, TOP_PAGES),
  }
}

interface Report {
  rows?: Array<{ dimensionValues: Array<{ value: string }>; metricValues: Array<{ value: string }> }>
}

interface PropertyRaw {
  property: string
  daily: Report
  pages: Report
}

async function fetchProperty(property: string, token: string, fetchImpl: typeof fetch): Promise<PropertyRaw> {
  const url = `${DATA}/${property}:runReport`
  const daily = await getJson<Report>(url, token, fetchImpl, {
    dateRanges: [{ startDate: `${DAYS - 1}daysAgo`, endDate: "today" }],
    dimensions: [{ name: "date" }],
    metrics: [{ name: "activeUsers" }],
    limit: DAYS + 1,
  })
  const pages = await getJson<Report>(url, token, fetchImpl, {
    dateRanges: [
      { startDate: "6daysAgo", endDate: "today", name: "last7" },
      { startDate: "13daysAgo", endDate: "7daysAgo", name: "prev7" },
    ],
    dimensions: [{ name: "landingPage" }],
    metrics: [{ name: "activeUsers" }],
    limit: 250,
  })
  return { property, daily, pages }
}

/** GA dates are YYYYMMDD. */
const isoDate = (d: string) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`

/** A venture may own several properties; their users and pages add up. */
function merge(raws: PropertyRaw[]) {
  const byDate = new Map<string, number>()
  const byPath = new Map<string, { path: string; last7: number; prev7: number }>()
  for (const raw of raws) {
    for (const r of raw.daily.rows ?? []) {
      const d = isoDate(r.dimensionValues[0]!.value)
      byDate.set(d, (byDate.get(d) ?? 0) + Number(r.metricValues[0]!.value))
    }
    for (const r of raw.pages.rows ?? []) {
      const path = r.dimensionValues[0]!.value
      const range = r.dimensionValues[1]?.value
      if (range !== "last7" && range !== "prev7") continue
      const p = byPath.get(path) ?? { path, last7: 0, prev7: 0 }
      p[range] += Number(r.metricValues[0]!.value)
      byPath.set(path, p)
    }
  }
  return {
    daily: [...byDate].map(([date, users]) => ({ date, users })),
    pages: [...byPath.values()],
  }
}

/**
 * Snapshots per venture with `ga_properties`: one `visitors_1d` row per data
 * day, and one `top_pages_7d` row for the run day. Also lists the account's
 * properties to ~/.orbit/ga-properties.json (names and sites, no secrets) so
 * the Ventures page can offer them. A property that fails (403 on one the
 * token cannot see) makes the run partial; the others still land.
 */
export async function collectGa(ctx: RunContext, fetchImpl: typeof fetch = fetch): Promise<CollectResult> {
  const res: CollectResult = { provider: "ga", sources: 0, inserted: 0, updated: 0, status: "ok", errors: [] }
  const token = await accessToken(fetchImpl)
  const dir = outDir(ctx.date)
  mkdirSync(dir, { recursive: true })

  try {
    // Raw first (CLAUDE.md): every Admin API response, rewritten as each one lands, so
    // the file holds whatever came back even if a later request or the parsing fails.
    const responses: Array<{ url: string; body: unknown }> = []
    const properties = await listProperties(token, fetchImpl, (url, body) => {
      responses.push({ url, body })
      writeFileSync(join(dir, "ga-properties.json"), JSON.stringify(responses, null, 2))
    })
    mkdirSync(orbitHome(), { recursive: true })
    writeFileSync(join(orbitHome(), "ga-properties.json"), JSON.stringify({ fetched_at: rfc3339(), properties }, null, 2))
  } catch (e) {
    res.errors.push(`property list: ${(e as Error).message}`)
    res.status = "partial"
  }

  for (const v of ctx.ventures) {
    if (v.ga_properties.length === 0) continue
    const raws: PropertyRaw[] = []
    for (const id of v.ga_properties.map(propertyName)) {
      res.sources++
      try {
        raws.push(await fetchProperty(id, token, fetchImpl))
      } catch (e) {
        res.errors.push(`${id}: ${(e as Error).message}`)
        res.status = "partial"
      }
    }
    if (raws.length === 0) continue
    // Raw first, so a parsing bug never costs the response (CLAUDE.md).
    writeFileSync(join(dir, `ga-${v.id}.json`), JSON.stringify(raws, null, 2))

    const fetched_at = rfc3339()
    const property = raws.map((r) => r.property).join(",")
    const { daily, pages } = merge(raws)
    const provenance = { endpoint: `${DATA}/{property}:runReport`, property, fetched_at }
    const rows: SnapshotInput[] = daily.map((d) => ({
      venture_id: v.id,
      metric: "visitors_1d",
      captured_at: d.date,
      period_start: d.date,
      period_end: d.date,
      value_int: d.users,
      source: "ga",
      source_kind: "provider_metric",
      provenance,
    }))
    const cmp = compareTraffic(daily, pages, ctx.date)
    rows.push({
      venture_id: v.id,
      metric: "top_pages_7d",
      captured_at: ctx.date,
      value_int: cmp.last7,
      value_num: cmp.change_pct,
      value_text: JSON.stringify(cmp),
      source: "ga",
      source_kind: "provider_metric",
      provenance,
    })
    const w = upsertSnapshots(ctx.db, rows)
    res.inserted += w.inserted
    res.updated += w.updated
  }
  ctx.log("ga collected", { sources: res.sources, inserted: res.inserted, updated: res.updated })
  return res
}
