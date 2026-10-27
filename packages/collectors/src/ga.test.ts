import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { open, outDir } from "@orbit/db"
import { parseVentures } from "@orbit/attribute"
import { collectGa, compareTraffic, listProperties } from "./ga.ts"
import { tokenPath } from "./ga-auth.ts"

const fx = (n: string) => JSON.parse(readFileSync(new URL(`./fixtures/${n}.json`, import.meta.url), "utf8"))
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

let home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "orbit-gac-"))
  process.env.ORBIT_HOME = home
  mkdirSync(join(home, "tokens"), { recursive: true })
  writeFileSync(
    tokenPath("123"),
    JSON.stringify({ access_token: "at-fake", refresh_token: "rt", expires_at: Date.now() + 600_000, client_id: "123.apps.example", account: "123" })
  )
})
afterEach(() => {
  delete process.env.ORBIT_HOME
  rmSync(home, { recursive: true, force: true })
})

/** Routes by URL; `forbid` makes a property answer 403 on its reports. */
function stub(forbid: string[] = []) {
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url)
    if (u.includes("accountSummaries")) return json(fx("ga-account-summaries"))
    if (u.includes("/dataStreams")) return json(fx("ga-data-streams"))
    if (forbid.some((p) => u.includes(p))) return json({ error: { message: "secret detail" } }, 403)
    const body = JSON.parse(String(init?.body))
    return json(body.dimensions[0].name === "date" ? fx("ga-daily") : fx("ga-pages"))
  })
}

const ventures = (extra = "") =>
  parseVentures(`ventures:\n  demo:\n    ga_properties: ["properties/000000001"]\n  quiet:\n    folders: ["/r/quiet"]\n${extra}`)

describe("compareTraffic", () => {
  const days = (users: number[]) => users.map((u, i) => ({ date: `2026-10-${String(i + 1).padStart(2, "0")}`, users: u }))

  it("rounds the week-over-week change", () => {
    const c = compareTraffic(days([14, 14, 14, 14, 14, 15, 15, 20, 20, 20, 20, 20, 24, 24]), [])
    expect(c).toMatchObject({ prev7: 100, last7: 148, change_pct: 48 })
  })

  it("is null when the previous week had no users", () => {
    expect(compareTraffic(days([0, 0, 0, 0, 0, 0, 0, 5, 5, 5, 5, 5, 5, 5]), []).change_pct).toBeNull()
  })

  it("counts calendar days, treating days GA omitted as zero", () => {
    // Only 3 days with data in the 14 ending 2026-10-14; the old row-based window would reach back to Sep.
    const c = compareTraffic(
      [
        { date: "2026-09-01", users: 500 },
        { date: "2026-10-02", users: 10 },
        { date: "2026-10-09", users: 20 },
        { date: "2026-10-14", users: 30 },
      ],
      []
    )
    expect(c).toMatchObject({ prev7: 10, last7: 50, change_pct: 400 })
  })

  it("anchors on an explicit end date when the newest days had no traffic", () => {
    const c = compareTraffic([{ date: "2026-10-01", users: 9 }], [], "2026-10-14")
    expect(c).toMatchObject({ last7: 0, prev7: 9, change_pct: -100 })
  })

  it("sorts pages by last7 and keeps five", () => {
    const pages = [1, 9, 3, 7, 5, 8, 2].map((n) => ({ path: `/p${n}`, last7: n, prev7: 0 }))
    expect(compareTraffic([], pages).top_pages.map((p) => p.path)).toEqual(["/p9", "/p8", "/p7", "/p5", "/p3"])
  })
})

describe("listProperties", () => {
  it("returns id, name and the first web stream URL", async () => {
    const props = await listProperties("at-fake", stub() as never)
    expect(props).toEqual([
      { id: "properties/000000001", name: "Demo Site", website: "https://demo.example.test" },
      { id: "properties/000000002", name: "Demo App", website: "https://demo.example.test" },
    ])
  })
})

describe("collectGa", () => {
  const date = "2026-10-27"
  const run = (f: ReturnType<typeof stub>, v = ventures()) => {
    const db = open(":memory:")
    for (const x of v) db.prepare("INSERT INTO venture (id, name, status) VALUES (?, ?, 'active')").run(x.id, x.name)
    return { db, go: () => collectGa({ db, date, ventures: v, log: () => {} }, f as never) }
  }

  it("writes raw first, upserts 90 provider_metric rows, and is idempotent", async () => {
    const { db, go } = run(stub())
    const a = await go()
    expect(a).toMatchObject({ provider: "ga", status: "ok", sources: 1, inserted: 91, updated: 0, errors: [] })
    const raw = JSON.parse(readFileSync(join(outDir(date), "ga-demo.json"), "utf8"))
    expect(raw[0].property).toBe("properties/000000001")

    const rows = db.prepare("SELECT * FROM metric_snapshot WHERE metric = 'visitors_1d'").all() as Array<Record<string, unknown>>
    expect(rows).toHaveLength(90)
    expect(rows[0]).toMatchObject({ venture_id: "demo", source: "ga", source_kind: "provider_metric" })
    expect(JSON.parse(rows[0]!.provenance as string)).toMatchObject({ property: "properties/000000001" })
    expect(Object.keys(JSON.parse(rows[0]!.provenance as string))).toEqual(expect.arrayContaining(["endpoint", "property", "fetched_at"]))

    const top = db.prepare("SELECT value_text FROM metric_snapshot WHERE metric = 'top_pages_7d'").pluck().get() as string
    expect(JSON.parse(top).top_pages[0]).toEqual({ path: "/", last7: 50, prev7: 40 })

    const b = await go()
    expect(b).toMatchObject({ inserted: 0, updated: 91 })
    expect(db.prepare("SELECT COUNT(*) FROM metric_snapshot").pluck().get()).toBe(91)
  })

  it("lists properties to ga-properties.json without a token or secret in it", async () => {
    await run(stub()).go()
    const text = readFileSync(join(home, "ga-properties.json"), "utf8")
    expect(JSON.parse(text).properties).toHaveLength(2)
    expect(text).not.toContain("at-fake")
  })

  it("writes the raw property-list responses to out/<date>/ before parsing them", async () => {
    // A summaries page that does not parse as expected still lands on disk first.
    const broken = vi.fn(async (url: string | URL | Request) =>
      String(url).includes("accountSummaries") ? json({ accountSummaries: "not a list" }) : json(fx("ga-data-streams")),
    )
    await run(broken as never).go()
    expect(JSON.parse(readFileSync(join(outDir(date), "ga-properties.json"), "utf8"))).toEqual([
      { url: expect.stringContaining("/accountSummaries?"), body: { accountSummaries: "not a list" } },
    ])

    await run(stub()).go()
    const raw = JSON.parse(readFileSync(join(outDir(date), "ga-properties.json"), "utf8")) as Array<{ url: string; body: unknown }>
    expect(raw.map((r) => r.url.replace(/\?.*/, ""))).toEqual([
      "https://analyticsadmin.googleapis.com/v1beta/accountSummaries",
      "https://analyticsadmin.googleapis.com/v1beta/properties/000000001/dataStreams",
      "https://analyticsadmin.googleapis.com/v1beta/properties/000000002/dataStreams",
    ])
    expect(raw[0]!.body).toEqual(fx("ga-account-summaries"))
    expect(JSON.stringify(raw)).not.toContain("at-fake")
  })

  it("skips ventures without ga_properties", async () => {
    const f = stub()
    const { db, go } = run(f)
    await go()
    expect(db.prepare("SELECT COUNT(*) FROM metric_snapshot WHERE venture_id = 'quiet'").pluck().get()).toBe(0)
  })

  it("marks a 403 partial with the property id, without throwing or leaking the body", async () => {
    const r = await run(stub(["000000001"])).go()
    expect(r.status).toBe("partial")
    expect(r.errors).toEqual(["properties/000000001: HTTP 403"])
    expect(JSON.stringify(r)).not.toContain("secret detail")
    expect(r.inserted).toBe(0)
  })
})
