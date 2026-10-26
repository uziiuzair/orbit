import { existsSync } from "node:fs"
import { dbPath, openReadonly, orbitData, type OrbitData } from "@orbit/db"

/**
 * The dashboard's one read. The UI opens the database read-only and never
 * migrates; `orbit init` and the daemon own the schema. A missing database is
 * a state to explain, not an error to throw.
 */
export function readOrbit(): OrbitData | null {
  const file = dbPath()
  if (!existsSync(file)) return null
  const db = openReadonly(file)
  try {
    return orbitData(db)
  } finally {
    db.close()
  }
}
