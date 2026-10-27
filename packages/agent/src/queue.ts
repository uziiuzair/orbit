import type { AgentTrigger } from "@orbit/db"

/** Quiet time after a venture's last new event before its briefing is prepared. */
export const QUIET_MS = 20 * 60_000

export type QueueStatus = "idle" | "queued" | "running"

/**
 * One agent run at a time, for the whole machine: a run spends model usage and spawns a
 * CLI, so ventures wait their turn. A queued venture absorbs further triggers (one run
 * will read everything new anyway); a trigger that lands while its venture is running
 * queues exactly one follow-up, because the run may have read before the new activity.
 * A run that throws is logged and never stops the queue. In-process and in-memory by
 * design: nothing is promised across a restart, the nightly job finds stale briefs again.
 */
export class BriefingQueue {
  private readonly waiting = new Map<string, AgentTrigger>()
  private readonly quiet = new Map<string, { timer: NodeJS.Timeout; due: number }>()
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

  status(ventureId: string): QueueStatus {
    if (this.running === ventureId) return "running"
    return this.waiting.has(ventureId) ? "queued" : "idle"
  }

  private pump(): void {
    if (this.running !== null) return
    const next = this.waiting.entries().next()
    if (next.done) return
    const [id, trigger] = next.value
    this.waiting.delete(id)
    this.running = id
    void Promise.resolve()
      .then(() => this.run(id, trigger))
      .catch((e) => this.onError(id, e))
      .finally(() => {
        this.running = null
        this.pump()
      })
  }
}
