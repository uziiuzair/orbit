import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { folderLabel, openWorktrees, ribbonLevels, rosterStatus } from "./roster.ts"

const base = { track: true, quiet: false, days_since: 2, waiting: 0, open_worktrees: 0 }

describe("rosterStatus", () => {
  it("says an untracked venture is not tracked, whatever else is true", () => {
    expect(rosterStatus({ ...base, track: false, waiting: 3 })).toBe("not tracked")
  })

  it("leads with what waits, then open worktrees", () => {
    expect(rosterStatus({ ...base, waiting: 3, open_worktrees: 1 })).toBe("3 waiting · 1 open worktree")
    expect(rosterStatus({ ...base, open_worktrees: 2 })).toBe("2 open worktrees")
  })

  it("names silence by its length", () => {
    expect(rosterStatus({ ...base, quiet: true, days_since: 15 })).toBe("gone quiet 2 weeks")
    expect(rosterStatus({ ...base, days_since: 95 })).toBe("3 months silent")
    expect(rosterStatus({ ...base, days_since: 400 })).toBe("1 year silent")
    expect(rosterStatus({ ...base, days_since: null })).toBe("never active")
  })

  it("says when a live venture was last active", () => {
    expect(rosterStatus({ ...base, days_since: 0.2 })).toBe("active today")
    expect(rosterStatus({ ...base, days_since: 1.5 })).toBe("active yesterday")
    expect(rosterStatus({ ...base, days_since: 5 })).toBe("active 5 days ago")
  })

  it("never uses an em-dash", () => {
    for (const s of [rosterStatus({ ...base, waiting: 1, open_worktrees: 1 }), rosterStatus({ ...base, days_since: 40 })]) {
      expect(s).not.toContain("\u2014")
    }
  })
})

describe("folderLabel", () => {
  it("shows two folder names and counts the rest", () => {
    const f = ["~/ooozzy/arlo", "~/ooozzy/arlo-desktop/", "~/ooozzy/a", "~/ooozzy/b", "~/ooozzy/c", "~/ooozzy/d", "~/ooozzy/e", "~/ooozzy/f"]
    expect(folderLabel(f)).toBe("arlo, arlo-desktop, +6")
    expect(folderLabel(["~/ooozzy/presence"])).toBe("presence")
    expect(folderLabel([])).toBe("no folders")
  })
})

describe("ribbonLevels", () => {
  it("shades on a log scale against the busiest fortnight, never hiding a single event", () => {
    const [levels] = ribbonLevels([[0, 1, 300], [0, 0, 0]])
    expect(levels![0]).toBe(0)
    expect(levels![2]).toBe(100)
    expect(levels![1]).toBeGreaterThanOrEqual(14)
    expect(levels![1]).toBeLessThan(50)
    expect(ribbonLevels([[0, 0]])).toEqual([[0, 0]])
  })
})

describe("invalid ventures.yml", () => {
  let home: string
  const prev = process.env.ORBIT_HOME
  const bad = "ventures:\n  Arlo:\n    folders: [~/ooozzy/arlo]\n"

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "orbit-roster-"))
    process.env.ORBIT_HOME = home
    writeFileSync(join(home, "ventures.yml"), bad)
  })

  afterEach(() => {
    if (prev === undefined) delete process.env.ORBIT_HOME
    else process.env.ORBIT_HOME = prev
    rmSync(home, { recursive: true, force: true })
  })

  it("readRoster explains the error instead of throwing", async () => {
    const { readRoster } = await import("./data.ts")
    const view = readRoster()
    expect(view).toMatchObject({ error: expect.stringMatching(/ventures\.yml has an error: .*venture ids are lowercase slugs/) })
  })

  it("setTrack refuses to write over it", async () => {
    const { setTrack } = await import("../app/ventures/actions.ts")
    await expect(setTrack("arlo", false)).rejects.toThrow(/ventures\.yml has an error/)
    expect(readFileSync(join(home, "ventures.yml"), "utf8")).toBe(bad)
  })
})

describe("openWorktrees", () => {
  it("counts worktrees with unmerged work, once each", () => {
    const lanes = [
      { worktree: "/w/a", state: "open" },
      { worktree: "/w/b", state: "idle" },
      { worktree: "/w/c", state: "merged" },
      { worktree: null, state: "open" },
    ]
    expect(openWorktrees({ lanes })).toBe(2)
  })
})
