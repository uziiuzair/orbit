import type { AgentTrigger } from "@orbit/db"

/** Quiet time after a venture's last new event before its briefing is prepared. */
export const QUIET_MS = 20 * 60_000

/** Tries after a run that never reached the model, one quiet period apart. */
export const MAX_RETRIES = 3

export type QueueStatus = "idle" | "queued" | "running"

/** Queue keys for Digs; anything else is a venture id. */
export const DIG_PREFIX = "dig:"

/**
 * One agent run at a time, for the whole machine: a run spends model usage and spawns a
 * CLI, so ventures wait their turn. A queued venture absorbs further triggers (one run
 * will read everything new anyway); a trigger that lands while its venture is running
 * queues exactly one follow-up, because the run may have read before the new activity.
 * A run that throws is logged and never stops the queue. In-process and in-memory by
 * design: nothing is promised across a restart, the nightly job finds stale briefs again.
 * Digs share the queue under "dig:<issue id>" keys: a click beats a background trigger,
 * so a waiting Dig runs next, but never stops a run already going.
 * A briefing that could not reach the model (the Mac slept, the network dropped) is
 * tried again after a quiet period rather than waiting for new work or the nightly job.
 */
export class BriefingQueue {
  private readonly waiting = new Map<string, AgentTrigger>()
  private readonly quiet = new Map<string, { timer: NodeJS.Timeout; due: number }>()
  private readonly retries = new Map<string, number>()
  private running: string | null = null

  constructor(
    private readonly run: (id: string, t: AgentTrigger) => Promise<unknown>,
    private readonly clock: () => number = Date.now,
    private readonly onError: (id: string, e: unknown) => void = (id, e) =>
      console.error(`[orbit] briefing for ${id} failed:`, e instanceof Error ? e.message : String(e)),
  ) {}

  /** New events landed for these ventures: start, or push back, their quiet timers. */
  activity(ventureIds: string[]): void {
    for (const id of ventureIds) {
      const old = this.quiet.get(id)
      if (old) clearTimeout(old.timer)
      this.arm(id, this.clock() + QUIET_MS)
    }
  }

  private arm(id: string, due: number): void {
    const timer = setTimeout(() => {
      // A timer that fires early (clock and timers drifting apart) waits out the rest.
      const left = due - this.clock()
      if (left > 0) return this.arm(id, due)
      this.quiet.delete(id)
      this.enqueue(id, "activity")
    }, Math.max(0, due - this.clock()))
    timer.unref?.()
    this.quiet.set(id, { timer, due })
  }

  enqueue(ventureId: string, t: AgentTrigger): void {
    const old = this.quiet.get(ventureId)
    if (old) {
      clearTimeout(old.timer)
      this.quiet.delete(ventureId)
    }
    // Already queued, or a follow-up already queued behind its running self: absorbed.
    // A manual trigger names itself in the record, so it wins over a background one.
    if (!this.waiting.has(ventureId) || t === "manual") this.waiting.set(ventureId, t)
    this.pump()
  }

  nightly(stale: string[]): void {
    for (const id of stale) this.enqueue(id, "nightly")
  }

  weekly(all: string[]): void {
    for (const id of all) this.enqueue(id, "weekly")
  }

  /** Dig into one issue. Already waiting or running: absorbed, the one run answers both clicks. */
  dig(issueId: string): void {
    const key = DIG_PREFIX + issueId
    if (this.running === key || this.waiting.has(key)) return
    this.waiting.set(key, "dig")
    this.pump()
  }

  /** A venture id, or a "dig:<issue id>" key. */
  status(key: string): QueueStatus {
    if (this.running === key) return "running"
    return this.waiting.has(key) ? "queued" : "idle"
  }

  private pump(): void {
    if (this.running !== null) return
    const dig = [...this.waiting].find(([k]) => k.startsWith(DIG_PREFIX))
    const next = dig ?? this.waiting.entries().next().value
    if (next === undefined) return
    const [id, trigger] = next
    this.waiting.delete(id)
    this.running = id
    void Promise.resolve()
      .then(() => this.run(id, trigger))
      .then((r) => this.settled(id, typeof r === "object" && r !== null && "retry" in r && r.retry === true))
      .catch((e) => {
        this.onError(id, e)
        // The watchdog lands here when a run outlives a sleeping Mac.
        this.settled(id, true)
      })
      .finally(() => {
        this.running = null
        this.pump()
      })
  }

  private settled(id: string, retry: boolean): void {
    if (id.startsWith(DIG_PREFIX)) return
    const tries = this.retries.get(id) ?? 0
    if (!retry || tries >= MAX_RETRIES) {
      this.retries.delete(id)
      return
    }
    if (this.quiet.has(id) || this.waiting.has(id)) return
    this.retries.set(id, tries + 1)
    this.arm(id, this.clock() + QUIET_MS)
  }
}
