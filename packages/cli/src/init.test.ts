import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { loadVentures, venturesPath } from "@orbit/attribute"
import { orbitHome } from "@orbit/db"
import { configPath, loadConfig, projectsRoot } from "@orbit/daemon"
import { init } from "./init.ts"

// vitest.setup.ts gives this file a temp HOME and ORBIT_HOME; each test starts from an empty home.
afterEach(() => {
  rmSync(orbitHome(), { recursive: true, force: true })
  rmSync(join(homedir(), "code"), { recursive: true, force: true })
})

describe("orbit init", () => {
  it("succeeds on a machine with no ~/ooozzy and writes a ventures.yml with only comments", () => {
    expect(existsSync(join(homedir(), "ooozzy"))).toBe(false)
    const done = init({})
    expect(done.some((l) => l.includes("ventures.yml"))).toBe(true)
    const text = readFileSync(venturesPath(), "utf8")
    expect(text.split("\n").every((l) => l === "" || l.startsWith("#"))).toBe(true)
    expect(text).toContain("orbit add")
    expect(loadVentures()).toEqual([])
    expect(projectsRoot(loadConfig())).toBeNull()
  })

  it("scaffolds from --root and remembers it as projectsRoot", () => {
    mkdirSync(join(homedir(), "code", "arlo", ".git"), { recursive: true })
    init({ root: "~/code" })
    expect(JSON.parse(readFileSync(configPath(), "utf8")).projectsRoot).toBe("~/code")
    expect(loadVentures().map((v) => v.id)).toEqual(["arlo"])
  })

  it("saves --root as projectsRoot in a config that already exists, keeping the rest", () => {
    mkdirSync(orbitHome(), { recursive: true })
    writeFileSync(configPath(), JSON.stringify({ port: 7400, ooozzyRoot: "~/ooozzy" }, null, 2) + "\n")
    mkdirSync(join(homedir(), "code", "arlo", ".git"), { recursive: true })
    init({ root: "~/code" })
    expect(JSON.parse(readFileSync(configPath(), "utf8"))).toEqual({ port: 7400, ooozzyRoot: "~/ooozzy", projectsRoot: "~/code" })
    expect(projectsRoot(loadConfig())).toBe("~/code")
    expect(loadVentures().map((v) => v.id)).toEqual(["arlo"])
  })

  it("leaves an existing config alone without --root", () => {
    mkdirSync(orbitHome(), { recursive: true })
    const text = JSON.stringify({ port: 7400 }) + "\n"
    writeFileSync(configPath(), text)
    init({})
    expect(readFileSync(configPath(), "utf8")).toBe(text)
  })

  it("does not fail when the configured root is missing", () => {
    init({ root: "~/code" })
    expect(loadVentures()).toEqual([])
  })
})
