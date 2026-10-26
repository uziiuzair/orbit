import { readFileSync } from "node:fs"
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
