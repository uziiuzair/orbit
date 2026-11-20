import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { finishAgentRun, open, startAgentRun } from "@orbit/db"
import { briefingCheck, rebuildHint, sandboxCheck, serviceCheck } from "./doctor.ts"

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

describe("serviceCheck", () => {
  const running = () => "\tstate = running\n\tpid = 99\n"
  const notLoaded = () => {
    throw new Error("Could not find service")
  }

  it("passes when the service runs, and when it is not installed", () => {
    expect(serviceCheck("launchd", running, base)).toEqual({ name: "background service", ok: true, detail: "running (pid 99)" })
    expect(serviceCheck("launchd", notLoaded, base)).toEqual({ name: "background service", ok: true, detail: "not installed (orbit start)" })
  })

  it("fails when installed but not running, pointing at the error log", () => {
    mkdirSync(join(base, "Library", "LaunchAgents"), { recursive: true })
    writeFileSync(join(base, "Library", "LaunchAgents", "fyi.ooozzy.orbit.plist"), "x")
    const c = serviceCheck("launchd", notLoaded, base)
    expect(c.ok).toBe(false)
    expect(c.detail).toMatch(/^installed but not running; see .*service\.err\.log$/)
  })

  it("passes where there is no service manager", () => {
    expect(serviceCheck(null).ok).toBe(true)
  })
})

describe("briefingCheck", () => {
  const run = (db: ReturnType<typeof open>, venture: string, status: "ok" | "failed", error?: string) =>
    finishAgentRun(db, startAgentRun(db, venture, "nightly", "claude-cli"), { status, ...(error ? { error } : {}) })

  it("passes with no runs, and when the newest run of each venture worked", () => {
    const db = open(":memory:")
    expect(briefingCheck(db)).toEqual({ name: "recent briefings", ok: true, detail: "none failing" })
    run(db, "arlo", "failed", "boom")
    run(db, "arlo", "ok")
    expect(briefingCheck(db).ok).toBe(true)
  })

  it("fails naming how many ventures and why", () => {
    const db = open(":memory:")
    run(db, "arlo", "failed", "unexpected tools visible: mcp__x__y")
    expect(briefingCheck(db)).toEqual({ name: "recent briefings", ok: false, detail: "1 failing; arlo: unexpected tools visible: mcp__x__y" })
  })

  it("lets old failures age out", () => {
    const db = open(":memory:")
    run(db, "arlo", "failed", "boom")
    expect(briefingCheck(db, new Date(Date.now() + 8 * 86_400_000)).ok).toBe(true)
  })
})
