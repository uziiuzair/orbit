import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { addVenture, moveFolder, renameVenture, setGaProperties, setTracked, splitFolder, unclaimedRepos } from "./edit.ts"
import { parseVentures } from "./ventures.ts"

const YML = `# my notes stay
ventures:
  arlo:
    folders: ["~/ooozzy/arlo*"] # inline too
  presence:
    folders: ["~/ooozzy/presence"]
`

describe("ventures.yml edits", () => {
  it("toggles tracking and keeps comments", () => {
    const off = setTracked(YML, "presence", false)
    expect(parseVentures(off).find((v) => v.id === "presence")!.track).toBe(false)
    expect(off).toContain("# my notes stay")
    expect(off).toContain("# inline too")
    const on = setTracked(off, "presence", true)
    expect(on).not.toContain("track")
    expect(parseVentures(on).every((v) => v.track)).toBe(true)
  })

  it("renames a venture without touching its id, folders or comments", () => {
    const out = renameVenture(YML, "presence", "  Milega   by Presence ")
    const v = parseVentures(out).find((x) => x.id === "presence")!
    expect(v).toMatchObject({ name: "Milega by Presence", folders: ["~/ooozzy/presence"] })
    expect(out).toContain("# my notes stay")
    expect(() => renameVenture(YML, "presence", "   ")).toThrow(/needs a name/)
    expect(() => renameVenture(YML, "presence", "x".repeat(61))).toThrow(/under 60/)
    expect(() => renameVenture(YML, "ghost", "Ghost")).toThrow(/no venture/)
  })

  it("refuses an unknown venture", () => {
    expect(() => setTracked(YML, "ghost", false)).toThrow(/no venture/)
  })

  it("adds a venture and refuses duplicates and bad slugs", () => {
    const out = addVenture(YML, "hobbyist", ["~/ooozzy/hobbyist"])
    expect(parseVentures(out).find((v) => v.id === "hobbyist")).toMatchObject({ name: "Hobbyist", track: true })
    expect(() => addVenture(out, "hobbyist", [])).toThrow(/exists/)
    expect(() => addVenture(YML, "Bad Name", [])).toThrow(/slug/)
  })

  it("lists repos no venture claims", () => {
    const root = mkdtempSync(join(tmpdir(), "orbit-root-"))
    try {
      for (const n of ["arlo", "arlo-desktop", "loose", "notes"]) mkdirSync(join(root, n))
      for (const n of ["arlo", "arlo-desktop", "loose"]) execFileSync("git", ["init", "-q", join(root, n)])
      const v = parseVentures(`ventures:\n  arlo:\n    folders: ["${root}/arlo*"]\n`)
      expect(unclaimedRepos(root, v)).toEqual(["loose"])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  describe("folders", () => {
    const TWO = `# top
ventures:
  arlo:
    folders: ["~/ooozzy/arlo*"] # glob
  persona:
    name: Persona Co
    status: paused
    folders:
      - ~/ooozzy/persona # the app
`

    it("moves a folder, removes the emptied venture and keeps comments", () => {
      const out = moveFolder(TWO, "~/ooozzy/persona", "persona", "arlo")
      const v = parseVentures(out)
      expect(v.map((x) => x.id)).toEqual(["arlo"])
      expect(v[0]!.folders).toEqual(["~/ooozzy/arlo*", "~/ooozzy/persona"])
      expect(out).toContain("# top")
      expect(out).toContain("# glob")
      expect(out).not.toContain("Persona Co")
    })

    it("keeps a venture that still has folders", () => {
      const yml = TWO.replace("- ~/ooozzy/persona # the app", "- ~/ooozzy/persona # the app\n      - ~/ooozzy/persona-2")
      const v = parseVentures(moveFolder(yml, "~/ooozzy/persona", "persona", "arlo"))
      expect(v.find((x) => x.id === "persona")).toMatchObject({ name: "Persona Co", folders: ["~/ooozzy/persona-2"] })
    })

    it("splits a folder out of a glob and keeps the glob", () => {
      const out = splitFolder(TWO, "~/ooozzy/arlo-vault", "arlo", "arlo-vault")
      const v = parseVentures(out)
      expect(v.find((x) => x.id === "arlo")!.folders).toEqual(["~/ooozzy/arlo*"])
      expect(v.find((x) => x.id === "arlo-vault")).toMatchObject({ name: "Arlo Vault", folders: ["~/ooozzy/arlo-vault"] })
      expect(out).toContain("# top")
      expect(out).toContain("# glob")
    })

    it("refuses unknown folders and ventures, duplicates and bad slugs", () => {
      expect(() => moveFolder(TWO, "~/ooozzy/nope", "persona", "arlo")).toThrow(/not one of/)
      expect(() => moveFolder(TWO, "~/ooozzy/persona", "ghost", "arlo")).toThrow(/no venture/)
      expect(() => moveFolder(TWO, "~/ooozzy/persona", "persona", "ghost")).toThrow(/no venture/)
      expect(() => moveFolder(TWO, "~/ooozzy/persona", "persona", "persona")).toThrow(/already/)
      expect(() => splitFolder(TWO, "~/ooozzy/nope", "arlo", "nope")).toThrow(/not one of/)
      expect(() => splitFolder(TWO, "~/ooozzy/arlo-x", "arlo", "persona")).toThrow(/exists/)
      expect(() => splitFolder(TWO, "~/ooozzy/arlo-x", "arlo", "Bad Id")).toThrow(/slug/)
    })
  })
})

describe("ga_properties", () => {
  const GA = `# top
ventures:
  milega:
    folders: [~/ooozzy/milega] # app
  arlo:
    folders: [~/ooozzy/arlo]
    ga_properties: [properties/9]
`

  it("sets a venture's properties and keeps comments", () => {
    const out = setGaProperties(GA, "milega", ["properties/1", "properties/2"])
    expect(parseVentures(out).find((v) => v.id === "milega")!.ga_properties).toEqual(["properties/1", "properties/2"])
    expect(out).toContain("# top")
    expect(out).toContain("# app")
  })

  it("replaces the list, and an empty list removes the key", () => {
    const out = setGaProperties(GA, "arlo", ["properties/3"])
    expect(parseVentures(out).find((v) => v.id === "arlo")!.ga_properties).toEqual(["properties/3"])
    const none = setGaProperties(GA, "arlo", [])
    expect(none).not.toContain("ga_properties")
    expect(parseVentures(none).find((v) => v.id === "arlo")!.ga_properties).toEqual([])
  })

  it("refuses an unknown venture", () => {
    expect(() => setGaProperties(GA, "ghost", ["properties/1"])).toThrow(/no venture/)
  })
})
