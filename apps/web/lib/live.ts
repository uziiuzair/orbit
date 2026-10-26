import { existsSync } from "node:fs"
import { open } from "@orbit/db"
import { venturesPath } from "@orbit/attribute"
import { runStage } from "@orbit/daemon/pipeline"

/**
 * Keeps the ledger current while the server is up (D14). The git lane is
 * local and cheap: with cursors per repo an incremental collect reads only
 * new commits, so the orbit moves within a minute of a commit landing. No
 * model is involved, and nothing runs when the server is not running.
 */

const INTERVAL_MS = 60_000

declare global {
  // Survives dev-server hot reloads, which re-evaluate this module.
  var __orbitLive: NodeJS.Timeout | undefined
}

export function collectNow(): void {
  if (!existsSync(venturesPath())) return
  const db = open()
  try {
    runStage("collect", { db })
    runStage("attribute", { db })
  } finally {
    db.close()
  }
}

export function startLive(): void {
  if (globalThis.__orbitLive) return
  const tick = () => {
    try {
      collectNow()
    } catch (e) {
      console.error("[orbit] live collect failed:", (e as Error).message)
    }
  }
  tick()
  globalThis.__orbitLive = setInterval(tick, INTERVAL_MS)
  globalThis.__orbitLive.unref()
}
