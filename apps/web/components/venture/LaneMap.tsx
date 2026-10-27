"use client"

import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react"
import type { LaneGraph } from "@orbit/collectors"
import { layoutLanes, type LanePath } from "../../lib/lane-layout"
import type { LaneStoryData } from "../../lib/venture-view"
import LaneStory from "./LaneStory"

/**
 * The metro map of a venture's lanes, drawn at the column's real pixel width so
 * the type stays crisp (the mockup stretched a fixed viewBox, which squashes
 * text). Geometry comes from layoutLanes; this file only decides which lanes
 * get a printed name, since real repos land a dozen short lanes in an evening
 * and their names cannot all fit. Every lane stays clickable and titled.
 *
 * A lane's printed name is what the lane was (the briefing's headline, else
 * the merge subject's own words); the branch rides after it in small mono
 * when there is room, and always in the tooltip.
 */

const DEFAULT_WIDTH = 980
const PAD_TOP = 24
const PAD_BOTTOM = 28
const MIN_H = 190
const MAX_H = 360
const TRACK_ROOM = 44
// Rough advance widths for the label faces at their sizes, so placement can
// avoid collisions without measuring text in the DOM on every render.
const CH_STRONG = 7
const CH_NOTE = 6.3
const CH_MONO = 6.4
const CH_BRANCH = 5.9
const BRANCH_GAP = 8
const MAX_LABEL_CHARS = 58
// Share of the width handed out evenly between lane events (see layoutLanes).
const COMPRESS = 0.6

type Box = [number, number, number, number]

interface PlacedLabel {
  lane_id: string
  x: number
  y: number
  text: string
  branch: string | null
  /** The full name and branch, for the tooltip. */
  tip: string
  note: { x: number; y: number; text: string } | null
  time: boolean
}

/** What the lane was, with its branch: "Photos graded and sorted (m17-photos)". */
const laneName = (s: LaneStoryData) => (s.label === s.short ? s.short : `${s.label} (${s.short})`)

const overlaps = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]

/** Shortened at a word where one is near, so a clipped name still reads as words. */
function clip(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  const cut = text.slice(0, Math.max(1, maxChars - 1))
  const space = cut.lastIndexOf(" ")
  return (space >= maxChars * 0.5 ? cut.slice(0, space) : cut).replace(/[\s,;:·-]+$/, "") + "…"
}

function placeLabels(
  paths: LanePath[],
  stories: Record<string, LaneStoryData>,
  order: string[],
  width: number,
  reserved: Box[],
): PlacedLabel[] {
  const byId = new Map(paths.map((p) => [p.lane_id, p]))
  const placed: Box[] = [...reserved]
  const out: PlacedLabel[] = []
  const right = width - 8
  for (const id of order) {
    const p = byId.get(id)
    const s = stories[id]
    if (!p || !s) continue
    const idle = s.state === "idle"
    const named = (n: number) => clip(s.label, n) + (idle ? " · idle" : "")
    const branch = s.label === s.short ? null : s.short
    // Longest first: the whole name with its branch, then without, then shorter.
    const candidates: Array<[string, string | null]> = [
      [named(MAX_LABEL_CHARS), branch],
      [named(MAX_LABEL_CHARS), null],
      [named(30), null],
      [named(18), null],
    ]
    const laneY = p.label.y + 6
    for (const [text, br] of candidates) {
      const w = text.length * CH_STRONG + (br ? BRANCH_GAP + br.length * CH_BRANCH : 0)
      // A label that would run off the right edge slides back to end there.
      const x = Math.max(4, Math.min(p.label.x, right - w))
      const box: Box = [x - 3, p.label.y - 13, x + w + 3, p.label.y + 3]
      const noteText = s.note ? clip(s.note, MAX_LABEL_CHARS) : null
      const noteW = noteText ? noteText.length * CH_NOTE : 0
      const noteX = Math.max(4, Math.min(x, right - noteW))
      const noteBox: Box | null = noteText ? [noteX - 3, laneY + 6, noteX + noteW + 3, laneY + 21] : null
      const boxes = noteBox ? [box, noteBox] : [box]
      if (boxes.some((b) => placed.some((q) => overlaps(b, q)))) continue
      placed.push(...boxes)
      out.push({
        lane_id: id,
        x,
        y: p.label.y,
        text,
        branch: br,
        tip: laneName(s),
        note: noteText ? { x: noteX, y: laneY + 18, text: noteText } : null,
        time: idle,
      })
      break
    }
  }
  return out
}

export default function LaneMap({
  graph,
  stories,
  notPushed,
  initial,
}: {
  graph: LaneGraph
  stories: Record<string, LaneStoryData>
  notPushed: boolean
  initial: string | null
}) {
  const wrap = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(DEFAULT_WIDTH)
  const [selected, setSelected] = useState<string | null>(initial)
  const [hover, setHover] = useState<string | null>(null)

  useEffect(() => {
    const el = wrap.current
    if (!el) return
    const ro = new ResizeObserver(([entry]) => {
      const w = Math.round(entry!.contentRect.width)
      if (w > 0) setWidth(w)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // A refresh can drop the selected lane out of the window; fall back rather
  // than leave the story pointing at nothing.
  const current = selected && stories[selected] ? selected : initial

  // Packing wants lanes in the order they started, and colours read best when
  // they follow that order left to right.
  const sorted = useMemo<LaneGraph>(
    () => ({ ...graph, lanes: [...graph.lanes].sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at)) }),
    [graph],
  )

  const layout = useMemo(() => {
    // Size the map to its tracks: one lane should not float in a tall empty
    // band, and twelve should not be crushed into a short one.
    const probe = layoutLanes(sorted, width, MAX_H * 2, { compress: COMPRESS })
    const reach = Math.max(0, ...probe.paths.map((p) => Math.abs(p.label.y + 6 - probe.trunkY)))
    const h = Math.min(MAX_H, Math.max(MIN_H, 2 * reach + 2 * TRACK_ROOM))
    return layoutLanes(sorted, width, h, { compress: COMPRESS })
  }, [sorted, width])

  const nowText = notPushed ? "NOW · NOT PUSHED" : "NOW"
  const trunkText = graph.trunk_label.toUpperCase()

  const labels = useMemo(() => {
    const recency = new Map(graph.lanes.map((l, i) => [l.id, i]))
    const rank = (id: string) => {
      const s = stories[id]
      if (id === current) return 0
      if (s?.note) return 1
      if (s?.state === "open") return 2
      if (s?.state === "idle") return 3
      return 4
    }
    const order = sorted.lanes
      .map((l) => l.id)
      .sort((a, b) => rank(a) - rank(b) || (recency.get(a) ?? 0) - (recency.get(b) ?? 0))
    const t = layout.trunkY
    const reserved: Box[] = [
      [layout.now.x - nowText.length * CH_MONO - 14, t + 8, layout.now.x + 10, t + 26],
      [16, t + 8, 24 + trunkText.length * CH_MONO, t + 26],
    ]
    return placeLabels(layout.paths, stories, order, layout.width, reserved)
  }, [layout, stories, sorted, graph.lanes, current, nowText, trunkText])

  const choose = (id: string) => setSelected(id)
  const onKey = (id: string) => (e: KeyboardEvent<SVGGElement>) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault()
      choose(id)
    }
  }

  const { width: w, height: h, trunkY, now } = layout
  const story = current ? stories[current] : null
  const storyPath = layout.paths.find((p) => p.lane_id === current)
  const storyStroke = !storyPath ? "var(--lane-1)" : storyPath.state === "idle" ? "var(--a-time)" : `var(--lane-${storyPath.color})`

  return (
    <>
      <div className="v-map-wrap" ref={wrap}>
        <svg
          className="v-map"
          width={w}
          height={h + PAD_TOP + PAD_BOTTOM}
          viewBox={`0 ${-PAD_TOP} ${w} ${h + PAD_TOP + PAD_BOTTOM}`}
          role="group"
          aria-label="Lane map"
          data-hovering={hover ? "" : undefined}
        >
          <g className="v-days" aria-hidden>
            {layout.days.map((d) => (
              <g key={d.label + d.x}>
                <line x1={d.x} x2={d.x} y1={-PAD_TOP + 4} y2={h + 6} />
                <text className="v-t-mono" x={d.x + 6} y={h + 20}>
                  {d.label}
                </text>
              </g>
            ))}
          </g>

          <line className="v-trunk" x1={20} x2={now.x} y1={trunkY} y2={trunkY} />
          <text className="v-t-mono v-t-halo" x={20} y={trunkY + 20} aria-hidden>
            {trunkText}
          </text>

          {layout.paths.map((p, i) => {
            const s = stories[p.lane_id]
            const idle = p.state === "idle"
            const stroke = idle ? "var(--a-time)" : `var(--lane-${p.color})`
            const name = s ? laneName(s) : p.lane_id
            return (
              <g
                key={p.lane_id}
                className="v-lane"
                data-state={p.state}
                data-selected={p.lane_id === current || undefined}
                data-hover={p.lane_id === hover || undefined}
                style={{ "--lane": stroke, "--i": i } as CSSProperties}
                role="button"
                tabIndex={0}
                aria-pressed={p.lane_id === current}
                aria-label={s ? `${name}: ${s.title}` : p.lane_id}
                onClick={() => choose(p.lane_id)}
                onKeyDown={onKey(p.lane_id)}
                onPointerEnter={() => setHover(p.lane_id)}
                onPointerLeave={() => setHover((x) => (x === p.lane_id ? null : x))}
              >
                <title>{s && s.title !== s.label ? `${name}: ${s.title}` : name}</title>
                <path className="v-lane-hit" d={p.d} />
                {/* pathLength lets the draw-in animate any length; a dashed idle lane
                    keeps real units so its dashes stay even. */}
                <path className="v-lane-line" d={p.d} pathLength={idle ? undefined : 1} />
                <circle className="v-lane-end" data-open={p.end.open || undefined} cx={p.end.x} cy={p.end.y} r={p.end.open ? 6.5 : 5.5} />
              </g>
            )
          })}

          <g className="v-now" aria-hidden>
            <circle className="v-now-glow" cx={now.x} cy={trunkY} r={15} />
            <circle className="v-now-dot" cx={now.x} cy={trunkY} r={7} />
            <text className="v-t-mono v-t-halo" x={now.x - 4} y={trunkY + 22} textAnchor="end" data-time={notPushed || undefined}>
              {nowText}
            </text>
          </g>

          <g className="v-labels" aria-hidden>
            {labels.map((l) => (
              <g
                key={l.lane_id}
                data-selected={l.lane_id === current || undefined}
                data-hover={l.lane_id === hover || undefined}
                onClick={() => choose(l.lane_id)}
                onPointerEnter={() => setHover(l.lane_id)}
                onPointerLeave={() => setHover((x) => (x === l.lane_id ? null : x))}
              >
                <title>{l.tip}</title>
                <text className="v-t-strong v-t-halo" data-time={l.time || undefined} x={l.x} y={l.y}>
                  {l.text}
                  {l.branch && (
                    <tspan className="v-t-branch" dx={BRANCH_GAP}>
                      {l.branch}
                    </tspan>
                  )}
                </text>
                {l.note && (
                  <text className="v-t-note v-t-halo" x={l.note.x} y={l.note.y}>
                    {l.note.text}
                  </text>
                )}
              </g>
            ))}
          </g>
        </svg>
      </div>
      {story && <LaneStory story={story} stroke={storyStroke} />}
    </>
  )
}
