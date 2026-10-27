import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { orbitHome } from "@orbit/db"

/**
 * One value from `~/.orbit/secrets.env`: KEY=value lines, `#` comments, no shell expansion.
 * Deliberately not loaded into process.env, so a secret only exists where a caller asks for it.
 */
export function readSecret(name: string): string | undefined {
  let text: string
  try {
    text = readFileSync(join(orbitHome(), "secrets.env"), "utf8")
  } catch {
    return undefined
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith("#")) continue
    const eq = line.indexOf("=")
    if (eq < 1) continue
    if (line.slice(0, eq).trim().replace(/^export\s+/, "") !== name) continue
    let value = line.slice(eq + 1).trim()
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.endsWith(value[0]!)) value = value.slice(1, -1)
    return value
  }
  return undefined
}

// Shorter values are too likely to be ordinary words to blank out of tool output.
const MIN_SECRET_CHARS = 8

/**
 * Every secret Orbit holds, for redaction: each value in secrets.env and every string in
 * tokens/*.json, at least 8 characters long. A token file's `account` is who the token
 * belongs to, not a credential, and stays readable (it is often the founder's own email
 * address, which appears in mail the briefing quotes). Read fresh on each call, so a
 * token refreshed mid-run is covered.
 */
export function secretValues(): string[] {
  const out = new Set<string>()
  let env = ""
  try {
    env = readFileSync(join(orbitHome(), "secrets.env"), "utf8")
  } catch {
    // No secrets file: nothing from it to redact.
  }
  for (const raw of env.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith("#")) continue
    const eq = line.indexOf("=")
    if (eq < 1) continue
    let value = line.slice(eq + 1).trim()
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.endsWith(value[0]!)) value = value.slice(1, -1)
    out.add(value)
  }
  const tokens = join(orbitHome(), "tokens")
  let names: string[] = []
  try {
    names = readdirSync(tokens).filter((n) => n.endsWith(".json"))
  } catch {
    // No tokens folder.
  }
  const walk = (v: unknown, key: string): void => {
    if (typeof v === "string") {
      if (key !== "account") out.add(v)
    } else if (Array.isArray(v)) {
      for (const x of v) walk(x, key)
    } else if (v !== null && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) walk(x, k)
    }
  }
  for (const n of names) {
    try {
      walk(JSON.parse(readFileSync(join(tokens, n), "utf8")), "")
    } catch {
      // A token file that does not parse holds nothing this can match on.
    }
  }
  // Longest first, so a secret that contains another is replaced whole.
  return [...out].filter((s) => s.length >= MIN_SECRET_CHARS).sort((a, b) => b.length - a.length)
}

/** The text with every occurrence of each secret replaced by "[redacted]". */
export function redactSecrets(text: string, secrets: string[] = secretValues()): string {
  let out = text
  for (const s of secrets) if (out.includes(s)) out = out.replaceAll(s, "[redacted]")
  return out
}
