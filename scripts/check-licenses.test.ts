import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { checkLicenses, isBanned, licenseOf, licensesUnder } from "./check-licenses.mjs"

describe("isBanned", () => {
  it("passes permissive licences and expressions of them", () => {
    for (const l of ["MIT", "Apache-2.0", "(MIT OR Apache-2.0)", "LGPL-3.0-or-later", "Apache-2.0 WITH LLVM-exception", "UNKNOWN"]) {
      expect(isBanned(l), l).toBe(false)
    }
  })

  it("catches a source-available licence anywhere in an SPDX expression", () => {
    for (const l of ["BUSL-1.1", "MIT OR BUSL-1.1", "(MIT OR Elastic-2.0)", "Apache-2.0 AND SSPL-1.0", "(PolyForm-Noncommercial-1.0.0)", "MIT AND (FSL-1.1-MIT OR ISC)"]) {
      expect(isBanned(l), l).toBe(true)
    }
  })
})

describe("checkLicenses", () => {
  it("names banned packages and lists packages with no licence", () => {
    const r = checkLicenses({
      MIT: [{ name: "a", versions: ["1.0.0"] }],
      "(MIT OR Elastic-2.0)": [{ name: "b", versions: ["2.0.0"] }],
      UNKNOWN: [{ name: "c", versions: ["0.1.0", "0.2.0"] }],
    })
    expect(r.banned).toEqual(["b@2.0.0 ((MIT OR Elastic-2.0))"])
    expect(r.unknown).toEqual(["c@0.1.0,0.2.0"])
    expect(r.licenses).toEqual(["MIT", "(MIT OR Elastic-2.0)", "UNKNOWN"])
  })
})

describe("licenseOf", () => {
  it("reads every manifest shape and falls back to UNKNOWN", () => {
    expect(licenseOf({ license: "MIT" })).toBe("MIT")
    expect(licenseOf({ license: { type: "ISC" } })).toBe("ISC")
    expect(licenseOf({ licenses: [{ type: "MIT" }, "Apache-2.0"] })).toBe("MIT OR Apache-2.0")
    expect(licenseOf({})).toBe("UNKNOWN")
    expect(licenseOf({ license: "" })).toBe("UNKNOWN")
  })
})

describe("licensesUnder", () => {
  let dir: string
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "orbit-licences-")))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const pkg = (path: string, manifest: object) => {
    mkdirSync(join(dir, path), { recursive: true })
    writeFileSync(join(dir, path, "package.json"), JSON.stringify(manifest))
  }

  it("finds packages in nested and scoped node_modules, and ignores folders outside them", () => {
    pkg(".", { name: "@ooozzy/orbit", version: "0.0.1", license: "MIT" })
    pkg("node_modules/a", { name: "a", version: "1.0.0", license: "MIT" })
    pkg("node_modules/a/node_modules/b", { name: "b", version: "2.0.0", license: "MIT OR BUSL-1.1" })
    pkg("dist/web/node_modules/@s/c", { name: "@s/c", version: "3.0.0" })
    pkg("dist/web/node_modules/a", { name: "a", version: "1.1.0", license: "MIT" })
    pkg("dist/web/.next/server", { name: "not-a-dependency", license: "SSPL-1.0" })
    const found = licensesUnder(dir)
    expect(found).toEqual({
      MIT: [{ name: "a", versions: ["1.0.0", "1.1.0"] }],
      "MIT OR BUSL-1.1": [{ name: "b", versions: ["2.0.0"] }],
      UNKNOWN: [{ name: "@s/c", versions: ["3.0.0"] }],
    })
    expect(checkLicenses(found).banned).toEqual(["b@2.0.0 (MIT OR BUSL-1.1)"])
  })
})
