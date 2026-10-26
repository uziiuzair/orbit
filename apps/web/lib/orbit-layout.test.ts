import { describe, expect, it } from "vitest"
import type { OrbitData, OrbitVenture } from "@orbit/db"
import { age, driftFor, headline, initials, isQuiet, place, radiusFor, ringFor } from "./orbit-layout.ts"

const NOW = "2026-10-27T00:00:00.000Z"
const v = (id: string, last: string | null, e7 = 0, e90 = 0): OrbitVenture => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
  status: "active",
  url: null,
  last_ts: last,
  first_ts: last,
  events_7d: e7,
  events_30d: e7,
  events_90d: e90,
  events_total: e90,
  recent: [],
})
const data = (ventures: OrbitVenture[]): OrbitData => ({
  now: NOW,
  ventures,
  edges: [],
  ledger: { events: 0, unknown: 0, last_collect: null },
})

describe("orbit layout", () => {
  it("rings follow recency, with abandoned and never-seen ventures outermost", () => {
    expect(ringFor(0.5)).toBe("week")
    expect(ringFor(7)).toBe("week")
    expect(ringFor(8)).toBe("month")
    expect(ringFor(45)).toBe("quarter")
    expect(ringFor(200)).toBe("drifting")
    expect(ringFor(null)).toBe("drifting")
  })

  it("drift places a venture inside its ring and clamps", () => {
    expect(driftFor("week", 0)).toBe(0)
    expect(driftFor("week", 3.5)).toBe(0.5)
    expect(driftFor("drifting", 5000)).toBe(1)
    expect(driftFor("drifting", null)).toBe(1)
  })

  it("size is log-scaled and capped", () => {
    expect(radiusFor(0)).toBe(10)
    expect(radiusFor(10_000)).toBe(22)
    expect(radiusFor(600)).toBe(radiusFor(10_000))
  })

  it("a halo needs momentum and then silence", () => {
    expect(isQuiet(20, 40)).toBe(true)
    expect(isQuiet(3, 40)).toBe(false)
    expect(isQuiet(20, 2)).toBe(false)
    expect(isQuiet(null, 0)).toBe(false)
  })

  it("initials and ages read cleanly", () => {
    expect(initials("Founders Circle")).toBe("FC")
    expect(initials("arlo")).toBe("AR")
    expect(age(null)).toBe("never")
    expect(age(1.5)).toBe("yesterday")
    expect(age(400)).toBe("a year ago")
  })

  it("places ventures from orbit data", () => {
    const [a, b] = place(data([v("arlo", "2026-10-26T00:00:00Z", 30, 120), v("dusty", null)]))
    expect(a).toMatchObject({ ring: "week", age: "yesterday", quiet: false })
    expect(b).toMatchObject({ ring: "drifting", age: "never", r: 10 })
  })
})

describe("headline", () => {
  it("names the busiest venture this week and what went quiet", () => {
    const h = headline(
      place(data([v("arlo", "2026-10-26T00:00:00Z", 30, 120), v("conduit", "2026-10-25T00:00:00Z", 4, 10), v("presence", "2026-10-01T00:00:00Z", 0, 40)]))
    )
    expect(h.before + h.hot + h.after).toBe("This week you moved 2 ventures, Arlo most. Presence has gone quiet.")
    expect(h.hot).toBe("Arlo most")
  })

  it("says the ledger is empty rather than inventing activity", () => {
    expect(headline(place(data([v("arlo", null)]))).hot).toBe("orbit run all")
  })

  it("never uses an em-dash", () => {
    const h = headline(place(data([v("presence", "2026-10-01T00:00:00Z", 0, 40)])))
    expect(h.before + h.hot + h.after).not.toMatch(/—/)
  })
})
