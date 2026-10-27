import Database from "better-sqlite3"
import { mkdirSync, readdirSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { dbPath, rfc3339 } from "./paths.ts"

export type DB = Database.Database

const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations")

/** Open read-write with WAL and foreign keys, then apply pending migrations. */
export function open(file: string = dbPath()): DB {
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true })
  const db = new Database(file)
  db.pragma("journal_mode = WAL")
  db.pragma("foreign_keys = ON")
  migrate(db)
  return db
}

/**
 * Open for reading only, without migrating, so a reader never races the daemon
 * on DDL. The web UI's page reads (lib/data.ts) and `orbit brief`'s report use
 * this; the web server's writes (venture edits, the briefing queue, live
 * collection) go through open().
 */
export function openReadonly(file: string = dbPath()): DB {
  const db = new Database(file, { readonly: true, fileMustExist: true })
  db.pragma("foreign_keys = ON")
  return db
}

export function migrate(db: DB, dir: string = MIGRATIONS): string[] {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_version (
    version    INTEGER PRIMARY KEY,
    name       TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )`)
  const applied = new Set(
    db.prepare("SELECT version FROM schema_version").pluck().all() as number[]
  )
  const files = readdirSync(dir)
    .filter((f) => /^\d{3}_.+\.sql$/.test(f))
    .sort()
  const ran: string[] = []
  for (const f of files) {
    const version = Number(f.slice(0, 3))
    if (applied.has(version)) continue
    const sql = readFileSync(join(dir, f), "utf8")
    db.transaction(() => {
      db.exec(sql)
      db.prepare("INSERT INTO schema_version (version, name, applied_at) VALUES (?, ?, ?)").run(
        version,
        f,
        rfc3339()
      )
    })()
    ran.push(f)
  }
  return ran
}
