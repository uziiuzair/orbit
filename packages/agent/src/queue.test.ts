import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { AgentTrigger } from "@orbit/db"
import { BriefingQueue, QUIET_MS } from "./queue.ts"

const MIN = 60_000

/** A run the test finishes by hand, so concurrency is observable. */
function harness() {
  const calls: Array<[string, AgentTrigger]> = []
  const gates: Array<() => void> = []
  let active = 0
  let peak = 0
  const run = (id: string, t: AgentTrigger) => {
    calls.push([id, t])
    active++
    peak = Math.max(peak, active)
    return new Promise<void>((resolve) => {
      gates.push(() => {
        active--
        resolve()
      })
    })
  }
  const finish = async () => {
    gates.shift()!()
    await vi.advanceTimersByTimeAsync(0)
  }
  return { calls, run, finish, peak: () => peak }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date("2026-10-27T09:00:00Z"))
})
afterEach(() => vi.useRealTimers())

describe("BriefingQueue", () => {
  it("runs once, 20 minutes after the last activity", async () => {
    const h = harness()
    const q = new BriefingQueue(h.run)
    q.activity(["arlo"])
    await vi.advanceTimersByTimeAsync(10 * MIN)
    q.activity(["arlo"])
    await vi.advanceTimersByTimeAsync(QUIET_MS - 1)
    expect(h.calls).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(h.calls).toEqual([["arlo", "activity"]])
    await h.finish()
    await vi.advanceTimersByTimeAsync(60 * MIN)
    expect(h.calls).toHaveLength(1)
  })

  it("runs ventures one at a time", async () => {
    const h = harness()
    const q = new BriefingQueue(h.run)
    q.enqueue("a", "nightly")
    q.enqueue("b", "nightly")
    await vi.advanceTimersByTimeAsync(0)
    expect(h.calls.map((c) => c[0])).toEqual(["a"])
    await h.finish()
    expect(h.calls.map((c) => c[0])).toEqual(["a", "b"])
    await h.finish()
    expect(h.peak()).toBe(1)
  })

  it("queues one follow-up for a running venture and absorbs repeats", async () => {
    const h = harness()
    const q = new BriefingQueue(h.run)
    q.enqueue("a", "manual")
    await vi.advanceTimersByTimeAsync(0)
    q.enqueue("a", "nightly")
    q.enqueue("a", "weekly")
    await h.finish()
    expect(h.calls).toEqual([["a", "manual"], ["a", "nightly"]])
    await h.finish()
    expect(h.calls).toHaveLength(2)
  })

  it("reports idle, queued and running", async () => {
    const h = harness()
    const q = new BriefingQueue(h.run)
    expect(q.status("a")).toBe("idle")
    q.enqueue("a", "manual")
    q.enqueue("b", "manual")
    await vi.advanceTimersByTimeAsync(0)
    expect(q.status("a")).toBe("running")
    expect(q.status("b")).toBe("queued")
    await h.finish()
    expect(q.status("a")).toBe("idle")
    expect(q.status("b")).toBe("running")
    await h.finish()
    expect(q.status("b")).toBe("idle")
  })

  it("keeps going after a run throws", async () => {
    const calls: string[] = []
    const errors: string[] = []
    const q = new BriefingQueue(
      async (id) => {
        calls.push(id)
        if (id === "a") throw new Error("boom")
      },
      Date.now,
      (id) => errors.push(id),
    )
    q.nightly(["a", "b"])
    await vi.advanceTimersByTimeAsync(0)
    expect(calls).toEqual(["a", "b"])
    expect(errors).toEqual(["a"])
    expect(q.status("a")).toBe("idle")
  })

  it("an explicit enqueue cancels a pending quiet timer", async () => {
    const h = harness()
    const q = new BriefingQueue(h.run)
    q.activity(["a"])
    q.enqueue("a", "manual")
    await vi.advanceTimersByTimeAsync(0)
    await h.finish()
    await vi.advanceTimersByTimeAsync(QUIET_MS * 2)
    expect(h.calls).toEqual([["a", "manual"]])
  })

  it("the default error handler survives a non-Error rejection", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const q = new BriefingQueue(() => Promise.reject(null))
    q.enqueue("a", "manual")
    await vi.advanceTimersByTimeAsync(0)
    expect(log).toHaveBeenCalledWith("[orbit] briefing for a failed:", "null")
    expect(q.status("a")).toBe("idle")
    log.mockRestore()
  })
  it("runs a queued dig before queued briefings but never preempts a running one", async () => {
    const h = harness()
    const q = new BriefingQueue(h.run)
    q.enqueue("a", "manual")
    await vi.advanceTimersByTimeAsync(0)
    q.enqueue("b", "nightly")
    q.dig("01ISSUE")
    await vi.advanceTimersByTimeAsync(0)
    expect(h.calls).toEqual([["a", "manual"]])
    expect(q.status("a")).toBe("running")
    expect(q.status("dig:01ISSUE")).toBe("queued")
    await h.finish()
    expect(h.calls).toEqual([["a", "manual"], ["dig:01ISSUE", "dig"]])
    expect(q.status("dig:01ISSUE")).toBe("running")
    expect(q.status("b")).toBe("queued")
    await h.finish()
    expect(h.calls).toEqual([["a", "manual"], ["dig:01ISSUE", "dig"], ["b", "nightly"]])
    await h.finish()
    expect(q.status("dig:01ISSUE")).toBe("idle")
    expect(h.peak()).toBe(1)
  })

  it("a second dig click on a queued issue is absorbed", async () => {
    const h = harness()
    const q = new BriefingQueue(h.run)
    q.enqueue("a", "manual")
    await vi.advanceTimersByTimeAsync(0)
    q.dig("01ISSUE")
    q.dig("01ISSUE")
    await h.finish()
    expect(h.calls).toEqual([["a", "manual"], ["dig:01ISSUE", "dig"]])
    // A click while it runs is absorbed too: the running Dig answers it.
    q.dig("01ISSUE")
    await h.finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.calls).toHaveLength(2)
    expect(q.status("dig:01ISSUE")).toBe("idle")
    expect(h.peak()).toBe(1)
  })
})
