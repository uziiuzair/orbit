import { describe, expect, it } from "vitest"
import { claudeTrusted } from "./claude-trust.ts"

// The file reader is injected: tests never read the real ~/.claude.json.
const withFile = (text: string | null) => ({ home: "/h", read: (p: string) => (p === "/h/.claude.json" ? text : null) })

describe("claudeTrusted", () => {
  it("is trusted when the folder or a folder above it accepted the trust dialog", () => {
    const file = JSON.stringify({ projects: { "/p/app": { hasTrustDialogAccepted: true }, "/w": { hasTrustDialogAccepted: true } } })
    expect(claudeTrusted("/p/app", withFile(file))).toBe(true)
    expect(claudeTrusted("/w/deep/repo", withFile(file))).toBe(true)
  })

  it("is untrusted when the file parses and the folder is absent or not accepted", () => {
    const file = JSON.stringify({ projects: { "/p/app": { hasTrustDialogAccepted: false }, "/p/other": {} } })
    expect(claudeTrusted("/p/app", withFile(file))).toBe(false)
    expect(claudeTrusted("/p/other", withFile(file))).toBe(false)
    expect(claudeTrusted("/p/new", withFile(file))).toBe(false)
    expect(claudeTrusted("/p/new", withFile("{}"))).toBe(false)
  })

  it("assumes trusted when the file is missing or does not parse", () => {
    expect(claudeTrusted("/p/app", withFile(null))).toBe(true)
    expect(claudeTrusted("/p/app", withFile("{ not json"))).toBe(true)
    expect(claudeTrusted("/p/app", withFile("[1, 2]"))).toBe(true)
  })
})
