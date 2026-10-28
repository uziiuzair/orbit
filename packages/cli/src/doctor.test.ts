import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { rebuildHint } from "./doctor.ts"

const saved = process.env.ORBIT_PKG
afterEach(() => {
  if (saved === undefined) delete process.env.ORBIT_PKG
  else process.env.ORBIT_PKG = saved
})

describe("rebuildHint", () => {
  it("names pnpm in a checkout", () => {
    delete process.env.ORBIT_PKG
    expect(rebuildHint()).toBe("pnpm rebuild better-sqlite3")
  })

  it("names npm for an install", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "orbit-doctor-")))
    try {
      mkdirSync(join(root, "dist"))
      writeFileSync(join(root, "dist", "cli.js"), "")
      process.env.ORBIT_PKG = root
      expect(rebuildHint()).toBe("npm rebuild -g better-sqlite3")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
