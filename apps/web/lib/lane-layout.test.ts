import { describe, expect, it } from "vitest"
import type { Lane, LaneGraph } from "@orbit/collectors"
import { layoutLanes } from "./lane-layout.ts"

// Local-time anchors so day ticks are the same wherever the suite runs.
const local = (d: number, h = 12) => new Date(2026, 9, d, h).toISOString()
const START = local(24, 0)
const NOW = local(27, 12)

const lane = (id: string, from: string, to: string | null, state: Lane["state"] = to ? "merged" : "open"): Lane => ({
  id: `r:${id}`,
  repo: "r",
  branch: id,
  worktree: null,
  started_at: from,
  merged_at: to,
  last_commit_at: to ?? from,
  state,
  ahead: 1,
  merge_subject: null,
})
const graph = (lanes: Lane[]): LaneGraph => ({
  window_start: START,
  now: NOW,
  trunk_label: "main",
  lanes,
  facts: [],
})
const W = 1000
const H = 300

describe("layoutLanes", () => {
  it("maps time linearly from window start to now", () => {
    const g = graph([lane("a", local(25, 0), local(26, 0))])
    const l = layoutLanes(g, W, H)
    expect(l.now.x).toBe(W - 20)
    const total = Date.parse(NOW) - Date.parse(START)
    const want = 20 + ((Date.parse(local(26, 0)) - Date.parse(START)) / total) * (W - 40)
    expect(l.paths[0]!.end.x).toBeCloseTo(want, 6)
    expect(l.days[0]!.x).toBe(20)
  })

  it("alternates tracks and never shares one between overlapping lanes", () => {
    const g = graph([
      lane("a", local(24, 6), local(26, 0)),
      lane("b", local(24, 12), local(26, 6)),
      lane("c", local(25, 0), local(27, 0)),
    ])
    const l = layoutLanes(g, W, H)
    const ys = l.paths.map((p) => p.end.y)
    // merged ends sit on the trunk, so read the track from the label instead
    const tracks = l.paths.map((p) => p.label.y + 6)
    expect(new Set(tracks).size).toBe(3)
    expect(tracks[0]!).toBeLessThan(l.trunkY)
    expect(tracks[1]!).toBeGreaterThan(l.trunkY)
    expect(tracks[2]!).toBeLessThan(tracks[0]!)
    expect(ys.every((y) => y === l.trunkY)).toBe(true)
  })

  it("reuses the nearest track once a lane has finished", () => {
    const g = graph([lane("a", local(24, 6), local(24, 18)), lane("b", local(25, 6), local(25, 18))])
    const [a, b] = layoutLanes(g, W, H).paths
    expect(b!.label.y).toBe(a!.label.y)
  })

  it("ends merged lanes on the trunk and open or idle lanes off it", () => {
    const g = graph([
      lane("m", local(24, 6), local(25, 6)),
      lane("o", local(24, 8), null, "open"),
      lane("i", local(24, 9), null, "idle"),
    ])
    const [m, o, i] = layoutLanes(g, W, H).paths
    expect(m!.end).toMatchObject({ y: 150, open: false })
    expect(o!.end.open).toBe(true)
    expect(o!.end.y).not.toBe(150)
    expect(o!.end.x).toBe(W - 20)
    expect(i!.end.open).toBe(true)
    expect(i!.end.y).not.toBe(150)
  })

  it("cycles colours 1..6 in lane order", () => {
    const lanes = Array.from({ length: 8 }, (_, n) => lane(`l${n}`, local(24, 1), local(24, 2)))
    const colors = layoutLanes(graph(lanes), W, H).paths.map((p) => p.color)
    expect(colors).toEqual([1, 2, 3, 4, 5, 6, 1, 2])
  })

  it("ticks every local day with a weekday label", () => {
    const l = layoutLanes(graph([]), W, H)
    expect(l.days.map((d) => d.label)).toEqual(["SAT 24", "SUN 25", "MON 26", "TUE 27"])
  })

  it("draws the trunk and days with zero lanes", () => {
    const l = layoutLanes(graph([]), W, H)
    expect(l.paths).toEqual([])
    expect(l.trunkY).toBe(150)
    expect(l.days.length).toBeGreaterThan(0)
  })

  it("emits the leave-trunk and rejoin curves for a merged lane", () => {
    const [p] = layoutLanes(graph([lane("a", local(24, 12), local(26, 12))]), W, H).paths
    expect(p!.d).toMatch(/^M[\d.]+ 150 C.* H[\d.]+ C.* [\d.]+ 150$/)
  })
})

describe("layoutLanes with compressed time", () => {
  const busy = graph([
    lane("a", local(25, 20), local(25, 21)),
    lane("b", local(25, 20), local(25, 22)),
    lane("c", local(25, 21), local(25, 23)),
  ])

  it("gives a short burst of lanes room that a linear axis does not", () => {
    const width = (l: ReturnType<typeof layoutLanes>, i: number) => {
      const xs = l.paths[i]!.d.match(/M([\d.]+)/)!
      return l.paths[i]!.end.x - Number(xs[1])
    }
    const linear = layoutLanes(busy, W, H)
    const bent = layoutLanes(busy, W, H, { compress: 0.6 })
    expect(width(linear, 0)).toBeLessThan(15)
    expect(width(bent, 0)).toBeGreaterThan(3 * width(linear, 0))
  })

  it("keeps time order, the window ends, and day ticks in sequence", () => {
    const l = layoutLanes(busy, W, H, { compress: 0.6 })
    expect(l.days[0]!.x).toBe(20)
    expect(l.now.x).toBe(W - 20)
    const dx = l.days.map((d) => d.x)
    expect([...dx].sort((a, b) => a - b)).toEqual(dx)
    const ends = l.paths.map((p) => p.end.x)
    expect(ends[0]!).toBeLessThan(ends[1]!)
    expect(ends[1]!).toBeLessThan(ends[2]!)
  })

  it("is linear when there is nothing to compress", () => {
    const g = graph([lane("a", START, null)])
    const bent = layoutLanes(g, W, H, { compress: 0.6 }).days
    layoutLanes(g, W, H).days.forEach((d, i) => expect(bent[i]!.x).toBeCloseTo(d.x, 6))
  })
})
