import type { Lane, LaneGraph, LaneState } from "@orbit/collectors"

/**
 * Geometry for the metro-style lane map. Pure: a LaneGraph in, SVG numbers out.
 * Time runs left to right on a straight trunk; each lane leaves the trunk when
 * its branch started and rejoins at its merge, or stops short if it is still
 * going. Tracks are packed greedily so two lanes alive at the same time never
 * draw on top of each other.
 */

export interface LanePath {
  lane_id: string
  d: string
  color: 1 | 2 | 3 | 4 | 5 | 6
  state: LaneState
  label: { x: number; y: number }
  end: { x: number; y: number; open: boolean }
}

export interface LaneMapLayout {
  width: number
  height: number
  trunkY: number
  days: Array<{ x: number; label: string }>
  paths: LanePath[]
  now: { x: number }
}

const PAD_X = 20
const CURVE_DX = 30
const MAX_TRACK_GAP = 40
const EDGE_PAD_Y = 12
const WEEKDAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"]

const fmt = (n: number) => String(Math.round(n * 10) / 10)

function dayLabel(d: Date): string {
  return `${WEEKDAYS[d.getDay()]} ${d.getDate()}`
}

/** Track slots alternate: 0 is the first above, 1 the first below, 2 the second above. */
function slotOffset(slot: number, gap: number): number {
  const row = Math.floor(slot / 2) + 1
  return (slot % 2 === 0 ? -1 : 1) * row * gap
}

function packTracks(spans: Array<[number, number]>): number[] {
  const busyUntil: number[] = []
  return spans.map(([start, end]) => {
    let slot = busyUntil.findIndex((until) => until <= start)
    if (slot === -1) slot = busyUntil.length
    busyUntil[slot] = end
    return slot
  })
}

function pathFor(xs: number, xe: number, trunkY: number, y: number, merged: boolean): string {
  // Short lanes shrink their curves so out and back never cross.
  const dx = Math.max(0, Math.min(CURVE_DX, (xe - xs) / 2))
  const h = dx / 2
  const out = `M${fmt(xs)} ${fmt(trunkY)} C${fmt(xs + h)} ${fmt(trunkY)} ${fmt(xs + h)} ${fmt(y)} ${fmt(xs + dx)} ${fmt(y)}`
  if (!merged) return `${out} H${fmt(xe)}`
  return `${out} H${fmt(xe - dx)} C${fmt(xe - h)} ${fmt(y)} ${fmt(xe - h)} ${fmt(trunkY)} ${fmt(xe)} ${fmt(trunkY)}`
}

export function layoutLanes(graph: LaneGraph, width: number, height: number): LaneMapLayout {
  const t0 = Date.parse(graph.window_start)
  const t1 = Date.parse(graph.now)
  const x0 = PAD_X
  const x1 = width - PAD_X
  const span = Math.max(1, t1 - t0)
  const xOf = (t: number) => x0 + (Math.min(Math.max(t, t0), t1) - t0) * ((x1 - x0) / span)
  const trunkY = height / 2

  const days: LaneMapLayout["days"] = []
  const day = new Date(t0)
  day.setHours(0, 0, 0, 0)
  if (day.getTime() < t0) day.setDate(day.getDate() + 1)
  for (; day.getTime() <= t1; day.setDate(day.getDate() + 1)) {
    days.push({ x: xOf(day.getTime()), label: dayLabel(day) })
  }

  const lanes: Lane[] = graph.lanes
  const slots = packTracks(
    lanes.map((l): [number, number] => [xOf(Date.parse(l.started_at)), xOf(l.merged_at ? Date.parse(l.merged_at) : t1)]),
  )
  const rows = Math.ceil((Math.max(-1, ...slots) + 1) / 2)
  const gap = rows === 0 ? MAX_TRACK_GAP : Math.min(MAX_TRACK_GAP, (height / 2 - EDGE_PAD_Y) / rows)

  const paths = lanes.map((l, i): LanePath => {
    const y = trunkY + slotOffset(slots[i]!, gap)
    const xs = xOf(Date.parse(l.started_at))
    const merged = l.state === "merged" && l.merged_at !== null
    // An idle lane stops where its last commit left it; an open one reaches now.
    const xe = merged ? xOf(Date.parse(l.merged_at!)) : l.state === "idle" ? xOf(Date.parse(l.last_commit_at)) : x1
    const xEnd = Math.max(xe, xs)
    return {
      lane_id: l.id,
      d: pathFor(xs, xEnd, trunkY, y, merged),
      color: ((i % 6) + 1) as LanePath["color"],
      state: l.state,
      label: { x: xs + Math.min(CURVE_DX, (xEnd - xs) / 2) + 4, y: y - 6 },
      end: { x: xEnd, y: merged ? trunkY : y, open: !merged },
    }
  })

  return { width, height, trunkY, days, paths, now: { x: x1 } }
}
