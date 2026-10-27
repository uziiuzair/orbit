import { BriefingQueue } from "@orbit/agent"
import { loadVentures } from "@orbit/attribute"
import { latestBrief, open, pruneObservations, type DB } from "@orbit/db"

/**
 * The one briefing queue of this server. It lives on globalThis because a dev hot reload
 * re-evaluates modules, and a second queue would run a second agent in parallel; server
 * actions can also load this module in a different bundle than the live loop does.
 * runBriefing is imported on first use so the agent (and the MCP SDK behind it) stays out
 * of the pages that never trigger a run.
 */
declare global {
  var __orbitQueue: BriefingQueue | undefined
}

export function briefingQueue(): BriefingQueue {
  globalThis.__orbitQueue ??= new BriefingQueue(async (id, trigger) => {
    const { runBriefing } = await import("@orbit/agent")
    return runBriefing(id, trigger)
  })
  return globalThis.__orbitQueue
}

/** Tracked ventures whose newest brief is older than their newest attributed event, or that have none. */
export function staleVentures(db: DB, ids: string[]): string[] {
  const newest = db.prepare(
    `SELECT MAX(e.ts) FROM events e
     JOIN event_ventures ev ON ev.event_id = e.event_id AND ev.superseded_by IS NULL
     WHERE ev.venture_id = ?`,
  ).pluck()
  return ids.filter((id) => {
    const brief = latestBrief(db, id)
    if (!brief) return true
    const last = newest.get(id) as string | null
    return last !== null && Date.parse(last) > Date.parse(brief.created_at)
  })
}

/** The nightly job: stale briefs, a weekly refresh of everything on Mondays, and observation housekeeping. */
export function runNightly(queue: BriefingQueue, db: DB, now: Date = new Date()): void {
  const tracked = loadVentures().filter((v) => v.track).map((v) => v.id)
  queue.nightly(staleVentures(db, tracked))
  if (now.getDay() === 1) queue.weekly(tracked)
  pruneObservations(db)
}

/** Opens its own connection: croner fires long after any request's connection closed. */
export function nightlyJob(queue: BriefingQueue = briefingQueue()): void {
  const db = open()
  try {
    runNightly(queue, db)
  } finally {
    db.close()
  }
}
