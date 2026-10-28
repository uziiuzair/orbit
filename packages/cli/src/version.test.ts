import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { cliVersion } from "./version.ts"

describe("cliVersion", () => {
  it("reads the checkout's package.json when no version is baked in", () => {
    const { version } = JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "..", "package.json"), "utf8")) as { version: string }
    expect(cliVersion()).toBe(version)
  })
})
