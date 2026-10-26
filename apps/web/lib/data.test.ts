import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { readOrbit, readVenturePage } from "./data.ts"

describe("a ventures.yml that does not parse", () => {
  let home: string
  const prev = process.env.ORBIT_HOME
  const error = expect.stringMatching(/^ventures\.yml has an error: .*venture ids are lowercase slugs/)

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "orbit-data-"))
    process.env.ORBIT_HOME = home
    writeFileSync(join(home, "ventures.yml"), "ventures:\n  Arlo:\n    folders: [~/ooozzy/arlo]\n")
  })

  afterEach(() => {
    if (prev === undefined) delete process.env.ORBIT_HOME
    else process.env.ORBIT_HOME = prev
    rmSync(home, { recursive: true, force: true })
  })

  it("readOrbit returns the error instead of throwing", () => {
    expect(readOrbit()).toEqual({ error })
  })

  it("readVenturePage returns the error instead of throwing", () => {
    expect(readVenturePage("arlo")).toEqual({ error })
  })

  it("a file that is not YAML at all is reported the same way", () => {
    writeFileSync(join(home, "ventures.yml"), "ventures: [unclosed\n")
    expect(readOrbit()).toEqual({ error: expect.stringMatching(/^ventures\.yml has an error: /) })
    expect(readVenturePage("arlo")).toEqual({ error: expect.stringMatching(/^ventures\.yml has an error: /) })
  })
})
