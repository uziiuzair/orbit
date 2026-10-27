import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { readSecret, redactSecrets, secretValues } from "./secrets.ts"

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

describe("redactSecrets", () => {
  let home: string
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "orbit-redact-"))
    process.env.ORBIT_HOME = home
  })
  afterEach(() => {
    delete process.env.ORBIT_HOME
    rmSync(home, { recursive: true, force: true })
  })

  // Fake values, made up for this test.
  const CLIENT_SECRET = "fake-client-secret-0001"
  const ACCESS = "ya29.fake-access-token-0002"
  const REFRESH = "1//fake-refresh-token-0003"

  it("blanks every secrets.env value and token string of 8 or more characters", () => {
    writeFileSync(join(home, "secrets.env"), `# note\nORBIT_GA_CLIENT_SECRET="${CLIENT_SECRET}"\nSHORT=abc\n`)
    mkdirSync(join(home, "tokens"))
    writeFileSync(
      join(home, "tokens", "ga-acct.json"),
      JSON.stringify({ access_token: ACCESS, refresh_token: REFRESH, expires_at: 1, client_id: "client-id-0004", account: "founder@example.com" }),
    )
    const text = `env ${CLIENT_SECRET}; bearer ${ACCESS}; refresh ${REFRESH}; ${REFRESH}; abc; mail founder@example.com`
    const out = redactSecrets(text)
    for (const s of [CLIENT_SECRET, ACCESS, REFRESH]) expect(out).not.toContain(s)
    expect(out).toBe("env [redacted]; bearer [redacted]; refresh [redacted]; [redacted]; abc; mail founder@example.com")
    expect(secretValues()).not.toContain("abc")
  })

  it("leaves text alone when there are no secrets files", () => {
    expect(secretValues()).toEqual([])
    expect(redactSecrets("nothing to hide")).toBe("nothing to hide")
  })
})
