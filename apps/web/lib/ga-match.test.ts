import { describe, expect, it } from "vitest"
import { parseVentures } from "@orbit/attribute"
import { suggestGaMapping, trafficSentence } from "./ga-match.ts"

const VENTURES = parseVentures(`ventures:
  milega:
    domains: [milega.pk]
  arlo:
    domains: [arlo.fyi]
  presence:
    folders: [~/ooozzy/presence]
`)

const prop = (id: string, website: string | null) => ({ id: `properties/${id}`, name: `P${id}`, website })

describe("suggestGaMapping", () => {
  it("maps a property to the venture whose domains include its host", () => {
    const m = suggestGaMapping([prop("1", "https://milega.pk")], VENTURES)
    expect(m.get("milega")).toEqual(["properties/1"])
  })

  it("strips www. before matching a domain", () => {
    const m = suggestGaMapping([prop("2", "https://www.arlo.fyi/")], VENTURES)
    expect(m.get("arlo")).toEqual(["properties/2"])
  })

  it("falls back to a venture id inside the host only when no domain matched", () => {
    const m = suggestGaMapping([prop("3", "https://presence-studio.example")], VENTURES)
    expect(m.get("presence")).toEqual(["properties/3"])
    // A domain match wins over an id that also appears in the host.
    const both = suggestGaMapping([prop("4", "https://presence.milega.pk")], VENTURES)
    expect(both.get("milega")).toEqual(["properties/4"])
    expect(both.has("presence")).toBe(false)
  })

  it("leaves unmatched properties and ones with no website out", () => {
    const m = suggestGaMapping([prop("5", "https://elsewhere.io"), prop("6", null)], VENTURES)
    expect([...m.values()].flat()).toEqual([])
  })
})

describe("trafficSentence", () => {
  const base = { top_pages: [] }
  it("says up, down or none", () => {
    expect(trafficSentence({ ...base, last7: 148, prev7: 100, change_pct: 48 })).toBe("Visitors up 48% week on week.")
    expect(trafficSentence({ ...base, last7: 88, prev7: 100, change_pct: -12 })).toBe("Visitors down 12% week on week.")
    expect(trafficSentence({ ...base, last7: 0, prev7: 0, change_pct: null })).toBe("No visitors last week.")
  })
})
