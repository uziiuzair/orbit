import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { Config, configPath, projectsRoot, writeDefaultConfig } from "./config.ts"

describe("projectsRoot", () => {
  it("is null by default, and a fresh config does not name ~/ooozzy", () => {
    const c = writeDefaultConfig()
    expect(projectsRoot(c)).toBeNull()
    expect(readFileSync(configPath(), "utf8")).not.toContain("ooozzy")
  })

  it("falls back to ooozzyRoot so an existing install keeps its root", () => {
    expect(projectsRoot(Config.parse({ ooozzyRoot: "~/ooozzy" }))).toBe("~/ooozzy")
  })

  it("prefers projectsRoot over ooozzyRoot", () => {
    expect(projectsRoot(Config.parse({ projectsRoot: "~/code", ooozzyRoot: "~/ooozzy" }))).toBe("~/code")
  })
})
