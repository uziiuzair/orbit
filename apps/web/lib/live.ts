import { existsSync } from "node:fs"
import { Cron } from "croner"
import { open } from "@orbit/db"
import { loadVentures, venturesPath } from "@orbit/attribute"
import { loadConfig } from "@orbit/daemon/config"
import { runStage } from "@orbit/daemon/pipeline"
import { briefingQueue, nightlyJob } from "./briefing-queue"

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
  var __orbitNightly: Cron | undefined
}

/**
 * Collect and attribute once. Returns how many events were newly attributed per venture,
 * and hands the tracked ones to the briefing queue, whose quiet timer decides when the
 * agent runs. Every caller (the live tick, a track toggle) feeds the queue this way.
 */
export async function collectNow(): Promise<Record<string, number>> {
  if (!existsSync(venturesPath())) return {}
  const db = open()
  try {
    await runStage("collect", { db })
    const attributed = await runStage("attribute", { db })
    const byVenture = (attributed.summary.by_venture ?? {}) as Record<string, number>
    const tracked = new Set(loadVentures().filter((v) => v.track).map((v) => v.id))
    const active = Object.keys(byVenture).filter((id) => byVenture[id]! > 0 && tracked.has(id))
    if (active.length > 0) briefingQueue().activity(active)
    return byVenture
  } finally {
    db.close()
  }
}

export function startLive(): void {
  if (globalThis.__orbitLive) return
  // Read before anything starts, so a bad config logs instead of leaving half a loop.
  let nightly: string
  try {
    nightly = loadConfig().schedule.nightly
  } catch (e) {
    console.error("[orbit] live loop not started, config unreadable:", (e as Error).message)
    return
  }
  const tick = () => {
    collectNow().catch((e) => console.error("[orbit] live collect failed:", (e as Error).message))
  }
  tick()
  globalThis.__orbitLive = setInterval(tick, INTERVAL_MS)
  globalThis.__orbitLive.unref()

  // The nightly time is the daemon's own (config.schedule.nightly). Started here, in the
  // running server, never at import: `next build` does not call startLive.
  if (!globalThis.__orbitNightly) {
    globalThis.__orbitNightly = new Cron(nightly, { unref: true }, () => {
      try {
        nightlyJob()
      } catch (e) {
        console.error("[orbit] nightly briefing job failed:", (e as Error).message)
      }
    })
  }
}
