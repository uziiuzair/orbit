import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { loadVentures } from "@orbit/attribute"

// Server actions call revalidatePath, which needs a Next request; here it is a no-op.
vi.mock("next/cache", () => ({ revalidatePath: () => {} }))
// Adding a folder runs a collect; these tests are about ventures.yml, not git.
vi.mock("./live.ts", () => ({ collectNow: async () => ({}) }))

const { readRoster } = await import("./data.ts")
const { addFolderAction } = await import("../app/ventures/actions.ts")

let home: string
const prev = process.env.ORBIT_HOME

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "orbit-root-")))
  process.env.ORBIT_HOME = join(home, "orbit")
  mkdirSync(join(home, "orbit"))
  mkdirSync(join(home, "projects", "arlo", ".git"), { recursive: true })
  mkdirSync(join(home, "projects", "loose", ".git"), { recursive: true })
  writeFileSync(join(home, "orbit", "ventures.yml"), `ventures:\n  arlo:\n    folders: [${join(home, "projects", "arlo")}]\n`)
})

afterEach(() => {
  if (prev === undefined) delete process.env.ORBIT_HOME
  else process.env.ORBIT_HOME = prev
  rmSync(home, { recursive: true, force: true })
})

const roster = () => {
  const r = readRoster()
  if (!r || "error" in r) throw new Error("no roster")
  return r
}

describe("the roster's projects root", () => {
  it("lists no unclaimed repos when no root is set", () => {
    writeFileSync(join(home, "orbit", "config.json"), "{}\n")
    expect(roster()).toMatchObject({ root: null, unclaimed: [] })
  })

  it("keeps an existing install's suggestions from ooozzyRoot", () => {
    writeFileSync(join(home, "orbit", "config.json"), JSON.stringify({ ooozzyRoot: join(home, "projects") }))
    expect(roster()).toMatchObject({ root: join(home, "projects"), unclaimed: ["loose"] })
  })

  it("reads projectsRoot first", () => {
    mkdirSync(join(home, "other", "fresh", ".git"), { recursive: true })
    writeFileSync(
      join(home, "orbit", "config.json"),
      JSON.stringify({ ooozzyRoot: join(home, "projects"), projectsRoot: join(home, "other") }),
    )
    expect(roster()).toMatchObject({ root: join(home, "other"), unclaimed: ["fresh"] })
  })
})

describe("addFolderAction", () => {
  it("adds any folder as a venture of its own, stored as its absolute path", async () => {
    mkdirSync(join(home, "far away", "Side Thing"), { recursive: true })
    expect(await addFolderAction(join(home, "far away", "Side Thing") + "/")).toEqual({ ok: true })
    expect(loadVentures().find((v) => v.id === "side-thing")!.folders).toEqual([join(home, "far away", "Side Thing")])
  })

  it("attaches a folder to a venture", async () => {
    mkdirSync(join(home, "arlo-web"))
    expect(await addFolderAction(join(home, "arlo-web"), "arlo")).toEqual({ ok: true })
    expect(loadVentures().find((v) => v.id === "arlo")!.folders).toEqual([join(home, "projects", "arlo"), join(home, "arlo-web")])
  })

  it("returns the failure instead of throwing, and leaves ventures.yml alone", async () => {
    const before = readFileSync(join(home, "orbit", "ventures.yml"), "utf8")
    expect(await addFolderAction(join(home, "projects", "arlo"))).toEqual({ ok: false, code: "error", error: "folder already belongs to arlo" })
    expect(await addFolderAction(join(home, "nowhere"))).toMatchObject({ ok: false, error: expect.stringMatching(/no folder at/) })
    expect(await addFolderAction("projects/loose")).toMatchObject({ ok: false, error: expect.stringMatching(/full path/) })
    expect(await addFolderAction(join(home, "projects", "loose"), "ghost")).toMatchObject({ ok: false, error: "unknown venture ghost" })
    expect(readFileSync(join(home, "orbit", "ventures.yml"), "utf8")).toBe(before)
  })
})
