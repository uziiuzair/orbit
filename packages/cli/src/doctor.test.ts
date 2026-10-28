import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { rebuildHint, sandboxCheck } from "./doctor.ts"

let base: string
const saved = { ORBIT_PKG: process.env.ORBIT_PKG, ORBIT_REPO: process.env.ORBIT_REPO }

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "orbit-doctor-")))
  delete process.env.ORBIT_PKG
  delete process.env.ORBIT_REPO
})

afterEach(() => {
  rmSync(base, { recursive: true, force: true })
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})

describe("rebuildHint", () => {
  it("builds the checkout's better-sqlite3", () => {
    writeFileSync(join(base, "pnpm-workspace.yaml"), "packages: []\n")
    expect(rebuildHint(base)).toBe(`npm run build-release --prefix "${join(base, "node_modules", "better-sqlite3")}"`)
  })

  it("builds the installed package's nested better-sqlite3", () => {
    mkdirSync(join(base, "dist"))
    writeFileSync(join(base, "dist", "cli.js"), "")
    writeFileSync(join(base, "package.json"), JSON.stringify({ name: "@ooozzy/orbit" }))
    expect(rebuildHint(join(base, "dist"))).toBe(`npm run build-release --prefix "${join(base, "node_modules", "better-sqlite3")}"`)
  })

  it("falls back to npm's global root when Orbit cannot find its own files", () => {
    expect(rebuildHint(base)).toBe(`npm run build-release --prefix "$(npm root -g)/@ooozzy/orbit/node_modules/better-sqlite3"`)
  })
})

describe("sandboxCheck", () => {
  it("passes off macOS, where the command policy alone is expected", () => {
    const c = sandboxCheck("linux", false)
    expect(c.ok).toBe(true)
    expect(c.detail).toBe("not on macOS; agent commands run behind the command policy only")
  })

  it("fails on macOS when sandbox-exec is missing", () => {
    const c = sandboxCheck("darwin", false)
    expect(c.ok).toBe(false)
    expect(c.detail).toMatch(/missing \/usr\/bin\/sandbox-exec/)
  })

  it("passes on macOS with sandbox-exec", () => {
    expect(sandboxCheck("darwin", true)).toEqual({ name: "sandbox-exec", ok: true, detail: "available" })
  })
})
