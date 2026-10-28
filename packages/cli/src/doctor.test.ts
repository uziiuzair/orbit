import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { rebuildHint } from "./doctor.ts"

let base: string
const saved = process.env.ORBIT_PKG

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "orbit-doctor-")))
  delete process.env.ORBIT_PKG
})

afterEach(() => {
  rmSync(base, { recursive: true, force: true })
  if (saved === undefined) delete process.env.ORBIT_PKG
  else process.env.ORBIT_PKG = saved
})

describe("rebuildHint", () => {
  it("names pnpm in a checkout", () => {
    writeFileSync(join(base, "pnpm-workspace.yaml"), "packages: []\n")
    expect(rebuildHint(base)).toBe("pnpm rebuild better-sqlite3")
  })

  it("names npm for an install", () => {
    mkdirSync(join(base, "dist"))
    writeFileSync(join(base, "dist", "cli.js"), "")
    writeFileSync(join(base, "package.json"), JSON.stringify({ name: "@ooozzy/orbit" }))
    expect(rebuildHint(join(base, "dist"))).toBe("npm rebuild -g better-sqlite3")
  })
})
