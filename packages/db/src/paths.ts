import { homedir } from "node:os"
import { join } from "node:path"

/** `~/.orbit`, overridable with ORBIT_HOME so tests and dev never touch the real one. */
export function orbitHome(): string {
  return process.env.ORBIT_HOME ?? join(homedir(), ".orbit")
}

export function dbPath(): string {
  return join(orbitHome(), "orbit.sqlite")
}

/** `out/<date>/`: raw provider responses and stage outputs land here before the DB is touched. */
export function outDir(date: string): string {
  return join(orbitHome(), "out", date)
}

export function expandHome(p: string): string {
  return p === "~" || p.startsWith("~/") ? join(homedir(), p.slice(1)) : p
}

/** Today in UTC as YYYY-MM-DD, the run-date convention for out/ and snapshots. */
export function utcDate(d: Date = new Date()): string {
  return d.toISOString().slice(0, 10)
}

/** RFC 3339 UTC, second precision, as every timestamp column expects. */
export function rfc3339(d: Date = new Date()): string {
  return d.toISOString().replace(/\.\d{3}Z$/, "Z")
}
