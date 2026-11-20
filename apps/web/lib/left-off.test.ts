import { describe, expect, it } from "vitest"
import type { ValidBriefing } from "@orbit/agent"
import { dayLabel, leftOffEntry, leftOffHeadline, touchedDay } from "./left-off.ts"

const src = [{ observation_id: "o1", quote: "something real", verified: true }]
const brief = (over: Partial<ValidBriefing>): ValidBriefing => ({
  headline: { text: "Production moved to Singapore.", hot: "", waiting_count: 1, sources: src },
  paragraph: [],
  waiting_on_you: [{ title: "Retire the Oregon database", context: "", kind: "decide", issue_id: null, sources: src }],
  lanes: [],
  inbox: [],
  left_off: null,
  traffic: null,
  grouping_suggestions: [],
  ...over,
})
const v = { id: "presence", name: "Presence", last_ts: "2026-10-26T11:27:39Z", events: 43 }

describe("dayLabel", () => {
  it("says yesterday, a weekday inside the week, and a full date past it", () => {
    expect(dayLabel("2026-10-26", "2026-10-27")).toBe("Yesterday")
    expect(dayLabel("2026-10-23", "2026-10-27")).toBe("Friday")
    expect(dayLabel("2026-10-19", "2026-10-27")).toBe("Monday 19 October")
  })
})

describe("leftOffHeadline", () => {
  it("counts in words and names the day", () => {
    expect(leftOffHeadline("Yesterday", 3)).toEqual({ before: "Yesterday you moved across ", hot: "three ventures", after: "." })
    expect(leftOffHeadline("Friday", 1)).toEqual({ before: "On Friday you worked on ", hot: "one venture", after: "." })
  })
})

describe("the last 36 hours", () => {
  it("the headline names the window instead of a day", () => {
    expect(leftOffHeadline("", 3, 36)).toEqual({ before: "In the last 36 hours you moved across ", hot: "three ventures", after: "." })
    expect(leftOffHeadline("", 1, 36)).toEqual({ before: "In the last 36 hours you worked on ", hot: "one venture", after: "." })
  })

  it("says which day a venture was last touched, since the window spans two or three", () => {
    const now = new Date(2026, 9, 27, 17, 0)
    expect(touchedDay(new Date(2026, 9, 27, 9, 5).toISOString(), now)).toBe("today")
    expect(touchedDay(new Date(2026, 9, 26, 23, 50).toISOString(), now)).toBe("yesterday")
    expect(touchedDay(new Date(2026, 9, 25, 23, 50).toISOString(), now)).toBe("Sunday")
  })
})

describe("leftOffEntry", () => {
  it("uses the briefing's left_off when the briefing is newer than the day's last event", () => {
    const b = brief({ left_off: { did: { text: "You moved production to Singapore.", sources: src }, next: { text: "Retire Oregon.", sources: src } } })
    expect(leftOffEntry(v, { created_at: "2026-10-27T00:06:48Z", valid: b })).toMatchObject({
      state: "brief",
      did: "You moved production to Singapore.",
      next: "Retire Oregon.",
    })
  })

  it("is pending with no briefing, or one written before the day's last event", () => {
    expect(leftOffEntry(v, null)).toMatchObject({ state: "pending", did: null, next: null })
    expect(leftOffEntry(v, { created_at: "2026-10-26T09:00:00Z", valid: brief({}) })).toMatchObject({ state: "pending" })
  })

  it("says failed, not on its way, when the newest try failed", () => {
    expect(leftOffEntry(v, null, true)).toMatchObject({ state: "failed", did: null })
    expect(leftOffEntry(v, { created_at: "2026-10-26T09:00:00Z", valid: brief({}) }, true)).toMatchObject({ state: "failed" })
  })

  it("keeps a briefing that covers the day even when a later try failed", () => {
    expect(leftOffEntry(v, { created_at: "2026-10-27T00:06:48Z", valid: brief({}) }, true)).toMatchObject({ state: "headline" })
  })

  it("falls back to a fresh briefing's headline and first waiting item when it has no left_off", () => {
    expect(leftOffEntry(v, { created_at: "2026-10-27T00:06:48Z", valid: brief({}) })).toMatchObject({
      state: "headline",
      did: "Production moved to Singapore.",
      next: "Retire the Oregon database",
    })
    const blank = brief({ headline: { text: "", hot: "", waiting_count: 0, sources: [] } })
    expect(leftOffEntry(v, { created_at: "2026-10-27T00:06:48Z", valid: blank })).toMatchObject({ state: "pending" })
  })
})
