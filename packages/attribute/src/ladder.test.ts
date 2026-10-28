import { describe, expect, it } from "vitest"
import type { EventRow } from "@orbit/db"
import { buildLadder } from "./ladder.ts"
import { globMatcher, parseVentures } from "./ventures.ts"
import { scaffoldVentures } from "./scaffold.ts"

const ventures = parseVentures(`
ventures:
  arlo:
    folders: ["/Users/u/ooozzy/arlo*", "/Users/u/ooozzy/persona"]
  presence:
    folders: ["/Users/u/ooozzy/presence"]
`)

function ev(over: Partial<EventRow>): EventRow {
  return {
    event_id: "01TEST",
    source: "git:///Users/u/ooozzy/arlo",
    source_ref: "abc",
    type: "git.commit",
    ts: "2026-10-01T00:00:00Z",
    observed_at: "2026-10-01T00:00:00Z",
    payload: "{}",
    payload_hash: "x",
    schema_ver: 1,
    subject: null,
    body: null,
    ...over,
  }
}

describe("attribution ladder", () => {
  const ladder = buildLadder(ventures)

  it("attributes by folder glob at 1.0", () => {
    const a = ladder.decide(ev({ subject: "/Users/u/ooozzy/arlo-desktop" }))
    expect(a).toMatchObject({ venture_id: "arlo", confidence: 1, method: "rule:path" })
  })

  it("covers paths beneath a matched folder", () => {
    expect(ladder.decide(ev({ subject: "/Users/u/ooozzy/persona/src/x.ts" })).venture_id).toBe("arlo")
  })

  it("a trailer wins over the path", () => {
    const a = ladder.decide(ev({ subject: "/Users/u/ooozzy/arlo", body: "fix\n\nVenture: presence" }))
    expect(a).toMatchObject({ venture_id: "presence", method: "rule:trailer" })
  })

  it("ignores a trailer naming an unknown venture and falls through", () => {
    const a = ladder.decide(ev({ subject: "/Users/u/ooozzy/arlo", body: "Venture: ghost-co" }))
    expect(a).toMatchObject({ venture_id: "arlo", method: "rule:path" })
  })

  it("sends an unmatched event to unknown, never to a guessed venture", () => {
    const a = ladder.decide(ev({ subject: "/Users/u/ooozzy/hobbyist", body: "Venture: ghost-co" }))
    expect(a).toEqual({ venture_id: "unknown", confidence: 0, method: "rule:none", rule_id: null })
  })

  it("does not let a glob prefix leak across folder names", () => {
    expect(ladder.decide(ev({ subject: "/Users/u/ooozzy/presence-templates" })).venture_id).toBe("unknown")
  })
})

describe("ventures.yml", () => {
  it("rejects reserved ids", () => {
    expect(() => parseVentures("ventures:\n  unknown:\n    folders: []\n")).toThrow(/reserved/)
  })

  it("reads a file of only comments, or an empty one, as no ventures yet", () => {
    expect(parseVentures("# Add one with `orbit add <folder>`.\n")).toEqual([])
    expect(parseVentures("")).toEqual([])
  })

  it("still refuses a file without a ventures key, and explains an empty ventures line", () => {
    expect(() => parseVentures("venture:\n  arlo:\n    folders: []\n")).toThrow()
    expect(() => parseVentures("defaults:\n  llm_threshold: 0.5\n")).toThrow()
    expect(() => parseVentures("ventures:\n")).toThrow("the `ventures:` line has nothing under it")
  })

  it("rejects non-slug ids", () => {
    expect(() => parseVentures("ventures:\n  Arlo:\n    folders: []\n")).toThrow()
  })

  it("glob * stays inside one segment", () => {
    const m = globMatcher("/r/arlo*")
    expect(m("/r/arlo-desktop")).toBe(true)
    expect(m("/r/arlo/x/y")).toBe(true)
    expect(m("/r/other/arlo")).toBe(false)
  })
})

describe("scaffold", () => {
  it("groups hyphen-extended folders under their root and skips non-repos", () => {
    const yml = scaffoldVentures("~/ooozzy", [
      { name: "arlo", isRepo: true },
      { name: "arlo-desktop", isRepo: true },
      { name: "baby-arlo", isRepo: true },
      { name: "founders-circle", isRepo: true },
      { name: "founders-circle-internal", isRepo: true },
      { name: "Experiments", isRepo: false },
      { name: "clients", isRepo: false },
    ])
    const v = parseVentures(yml)
    expect(v.map((x) => x.id)).toEqual(["arlo", "baby-arlo", "founders-circle"])
    expect(v.find((x) => x.id === "arlo")!.folders).toEqual(["~/ooozzy/arlo*"])
    expect(v.find((x) => x.id === "baby-arlo")!.folders).toEqual(["~/ooozzy/baby-arlo"])
    expect(v.find((x) => x.id === "founders-circle")!.name).toBe("Founders Circle")
    expect(yml).toMatch(/Skipped.*Experiments, clients/)
  })
})
