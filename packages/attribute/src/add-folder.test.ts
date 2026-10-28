import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { addFolder, folderSlug, resolveFolder } from "./add-folder.ts"
import { parseVentures } from "./ventures.ts"

const YML = `# my notes stay
ventures:
  arlo:
    folders: ["/work/arlo*"] # inline too
  presence:
    name: Presence
    folders: ["/work/presence"]
`

describe("addFolder", () => {
  it("makes a venture of its own, its id slugged from the folder name", () => {
    const out = addFolder(YML, "/Users/me/Code/My Side_Project", {})
    const v = parseVentures(out).find((x) => x.id === "my-side-project")!
    expect(v).toMatchObject({ name: "My Side Project", folders: ["/Users/me/Code/My Side_Project"] })
    expect(out).toContain("# my notes stay")
    expect(out).toContain("# inline too")
  })

  it("takes a name for the new venture", () => {
    const out = addFolder(YML, "/elsewhere/tool", { name: "The Tool" })
    expect(parseVentures(out).find((x) => x.id === "tool")).toMatchObject({ name: "The Tool", folders: ["/elsewhere/tool"] })
  })

  it("attaches the folder to an existing venture with venture", () => {
    const out = addFolder(YML, "/elsewhere/presence-api", { venture: "presence" })
    expect(parseVentures(out).find((x) => x.id === "presence")!.folders).toEqual(["/work/presence", "/elsewhere/presence-api"])
    expect(parseVentures(out)).toHaveLength(2)
    expect(out).toContain("# my notes stay")
  })

  it("refuses a folder a venture already claims, literally or through a glob", () => {
    expect(() => addFolder(YML, "/work/presence", {})).toThrow("folder already belongs to presence")
    expect(() => addFolder(YML, "/work/presence", { venture: "arlo" })).toThrow("folder already belongs to presence")
    expect(() => addFolder(YML, "/work/arlo-desktop", {})).toThrow("folder already belongs to arlo")
  })

  it("refuses an id clash without venture", () => {
    expect(() => addFolder(YML, "/elsewhere/presence", {})).toThrow("venture presence already exists")
  })

  it("refuses an unknown venture", () => {
    expect(() => addFolder(YML, "/elsewhere/x", { venture: "ghost" })).toThrow("unknown venture ghost")
  })

  it("refuses a relative path and a name with nothing to slug", () => {
    expect(() => addFolder(YML, "relative/x", {})).toThrow(/absolute/)
    expect(() => addFolder(YML, "/elsewhere/日本", {})).toThrow(/--venture/)
  })

  it("keeps a long path with spaces on one line", () => {
    const long = "/Users/someone/Library/Mobile Documents/com~apple~CloudDocs/Projects/Some Long Project Name"
    const out = addFolder(YML, long, {})
    expect(out.split("\n").some((l) => l.endsWith(long))).toBe(true)
  })

  it("adds the first venture to a ventures.yml that only has comments", () => {
    const out = addFolder("# Orbit ventures.\n# Add one with `orbit add <folder>`.\n", "/elsewhere/first", {})
    expect(parseVentures(out)).toMatchObject([{ id: "first", folders: ["/elsewhere/first"] }])
    expect(out).toContain("orbit add")
    expect(out).not.toContain("{")
  })
})

describe("folderSlug", () => {
  it("keeps lowercase ASCII letters, digits and hyphens", () => {
    expect(folderSlug("/a/My App 2")).toBe("my-app-2")
    expect(folderSlug("/a/--Café--")).toBe("caf")
    expect(folderSlug("/a/日本")).toBe("")
  })
})

describe("resolveFolder", () => {
  let base: string
  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "orbit-add-")))
  })
  afterEach(() => rmSync(base, { recursive: true, force: true }))

  it("turns ~/x/, a spaced path and a symlink into one absolute realpath", () => {
    const real = realpathSync(homedir())
    const want = join(real, "My Project")
    mkdirSync(want, { recursive: true })
    try {
      symlinkSync(want, join(base, "link"))
      expect(resolveFolder("~/My Project/")).toBe(want)
      expect(resolveFolder(want)).toBe(want)
      expect(resolveFolder(join(base, "link") + "/")).toBe(want)
      expect(resolveFolder("My Project", real)).toBe(want)
    } finally {
      // The folder is in the shared temp HOME, not under base: a failed assertion must not leave it for the next test.
      rmSync(want, { recursive: true, force: true })
    }
  })

  it("sees a folder claimed through a symlinked entry as already claimed", () => {
    mkdirSync(join(base, "real", "app", "sub"), { recursive: true })
    symlinkSync(join(base, "real"), join(base, "alias"))
    const yml = `ventures:\n  app:\n    folders: ["${join(base, "alias", "app")}"]\n`
    expect(() => addFolder(yml, resolveFolder(join(base, "real", "app")), {})).toThrow("folder already belongs to app")
    expect(() => addFolder(yml, resolveFolder(join(base, "real", "app", "sub")), {})).toThrow("folder already belongs to app")
    expect(parseVentures(addFolder(yml, resolveFolder(join(base, "real")), {})).map((v) => v.id)).toEqual(["app", "real"])
  })

  it("refuses a path that is missing or not a directory", () => {
    writeFileSync(join(base, "file.txt"), "x")
    expect(() => resolveFolder(join(base, "nope"))).toThrow(/no folder at/)
    expect(() => resolveFolder(join(base, "file.txt"))).toThrow(/is not a folder/)
    expect(() => resolveFolder("   ")).toThrow(/a folder path/)
  })
})
