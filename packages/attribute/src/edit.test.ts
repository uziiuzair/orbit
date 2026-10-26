import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { addVenture, setTracked, unclaimedRepos } from "./edit.ts"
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
})
