import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { readSecret } from "./secrets.ts"

describe("readSecret", () => {
  let home: string
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "orbit-secrets-"))
    process.env.ORBIT_HOME = home
  })
  afterEach(() => {
    delete process.env.ORBIT_HOME
    rmSync(home, { recursive: true, force: true })
  })

  it("reads KEY=value lines, skipping comments and blanks", () => {
    writeFileSync(join(home, "secrets.env"), "# note\n\nA=one\nB = two=2\nexport C=three\n")
    expect(readSecret("A")).toBe("one")
    expect(readSecret("B")).toBe("two=2")
    expect(readSecret("C")).toBe("three")
  })

  it("strips matching quotes and does not expand variables", () => {
    writeFileSync(join(home, "secrets.env"), 'Q="quoted"\nS=\'single\'\nV=$HOME/x\n')
    expect(readSecret("Q")).toBe("quoted")
    expect(readSecret("S")).toBe("single")
    expect(readSecret("V")).toBe("$HOME/x")
  })

  it("returns undefined for a missing key or missing file, and does not touch process.env", () => {
    expect(readSecret("A")).toBeUndefined()
    writeFileSync(join(home, "secrets.env"), "A=one\n")
    expect(readSecret("NOPE")).toBeUndefined()
    expect(process.env.A).toBeUndefined()
  })
})
