import type { AgentTrigger } from "@orbit/db"
import { BriefingQueue, DIG_PREFIX } from "@orbit/agent/queue"
import { loadConfig } from "@orbit/daemon/config"
import { loadVentures } from "@orbit/attribute"
import { latestBrief, open, pruneObservations, type DB } from "@orbit/db"

/**
 * The one briefing queue of this server. It lives on globalThis because a dev hot reload
 * re-evaluates modules, and a second queue would run a second agent in parallel; server
 * actions can also load this module in a different bundle than the live loop does.
 * The queue comes from the "@orbit/agent/queue" subpath and runBriefing is imported on
 * first use, so the agent and the MCP SDK behind it stay out of the page bundles.
 */
declare global {
  var __orbitQueue: BriefingQueue | undefined
}

export function briefingQueue(): BriefingQueue {
  globalThis.__orbitQueue ??= new BriefingQueue(async (key, trigger) => {
    const { runBriefing, runDig } = await import("@orbit/agent")
    let timeoutMs = 600_000
    try {
      timeoutMs = loadConfig().agent.timeoutMs
    } catch {
      // A bad config fails the run itself; the watchdog just keeps its default.
    }
    if (key.startsWith(DIG_PREFIX)) return watched(`dig for ${key.slice(DIG_PREFIX.length)}`, runDig(key.slice(DIG_PREFIX.length)), timeoutMs + WATCHDOG_SLACK_MS)
    return guardedRun(key, trigger, runBriefing, timeoutMs + WATCHDOG_SLACK_MS)
  })
  return globalThis.__orbitQueue
}

const WATCHDOG_SLACK_MS = 60_000

/**
 * What the queue runs. Triggers are delayed (a 20 minute timer, a nightly list built hours
 * ago), so ventures.yml is read again now: a background trigger for a venture that is
 * untracked or gone since is dropped without an agent run. The watchdog rejects a run
 * that never settles, so it cannot block the queue forever.
 */
export async function guardedRun(
  id: string,
  trigger: AgentTrigger,
  run: (id: string, t: AgentTrigger) => Promise<unknown>,
  watchdogMs: number,
): Promise<unknown> {
  const venture = loadVentures().find((v) => v.id === id)
  if (!venture || (!venture.track && trigger !== "manual")) {
    console.log(`[orbit] skipped ${trigger} briefing for ${id}: ${venture ? "not tracked" : "no longer in ventures.yml"}`)
    return "skipped"
  }
  return watched(`briefing for ${id}`, run(id, trigger), watchdogMs)
}

/** Rejects when `run` has not settled within watchdogMs, so it cannot block the queue forever. */
async function watched<T>(what: string, run: Promise<T>, watchdogMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const watchdog = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not finish within ${Math.round(watchdogMs / 1000)}s`)), watchdogMs)
    timer.unref?.()
  })
  try {
    return await Promise.race([run, watchdog])
  } finally {
    clearTimeout(timer)
  }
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
