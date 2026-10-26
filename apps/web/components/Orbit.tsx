"use client"

import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceRadial,
  forceSimulation,
  type Simulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from "d3-force"
import { drag as d3Drag } from "d3-drag"
import { select as d3Select } from "d3-selection"
import { zoom as d3Zoom, zoomIdentity, type ZoomBehavior } from "d3-zoom"
import type { OrbitEdge } from "@orbit/db"
import { BANDS, RINGS, type PlacedVenture } from "../lib/orbit-layout"

/**
 * The orbit: you at the centre, every venture placed by how recently you
 * touched it, silence made spatial, and a line between ventures you work on
 * the same days.
 *
 * Ported from Arlo desktop's contacts orbit (arlo-desktop/app/src/views/
 * contacts/Orbit.tsx). The same d3-force arrangement: forceRadial owns the
 * radial axis so distance keeps its meaning, forceCollide guarantees no two
 * discs overlap, and a weak link force lets ventures that share days cluster
 * angularly within their ring. Radius is read as recency; angle as which
 * ventures travel together.
 */

interface GraphNode extends SimulationNodeDatum {
  id: string
  v: PlacedVenture
  /** The radius this node is pulled toward: its ring, plus its drift. */
  target: number
  r: number
}

type GraphLink = SimulationLinkDatum<GraphNode>

function useContainerSize() {
  const ref = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 640, height: 520 })

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const obs = new ResizeObserver(([entry]) => {
      if (!entry) return
      const { width, height } = entry.contentRect
      // A hidden container measures zero, and feeding that to the simulation
      // collapses every node onto the origin. Keep the last good size instead.
      if (width > 0 && height > 0) setSize({ width, height: Math.max(420, height) })
    })
    obs.observe(el)
    if (el.clientWidth > 0) {
      setSize({ width: el.clientWidth, height: Math.max(420, el.clientHeight) })
    }
    return () => obs.disconnect()
  }, [])

  return { ref, size }
}

export interface OrbitProps {
  ventures: PlacedVenture[]
  edges: OrbitEdge[]
  selectedId: string | null
  onSelect: (id: string) => void
}

export default function Orbit({ ventures, edges, selectedId, onSelect }: OrbitProps) {
  const { ref: containerRef, size } = useContainerSize()
  const svgRef = useRef<SVGSVGElement>(null)
  const layerRef = useRef<SVGGElement>(null)
  const simRef = useRef<Simulation<GraphNode, GraphLink> | null>(null)
  const zoomRef = useRef<ZoomBehavior<SVGSVGElement, unknown> | null>(null)

  const [, setTick] = useState(0)
  const [transform, setTransform] = useState({ x: 0, y: 0, k: 1 })
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  // Positions come from the measured container and floating-point trig, and
  // neither is the same on the server. Paint the rings and you there; place
  // ventures once mounted, so hydration has nothing to disagree about.
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])

  const reduced = useMemo(
    () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    []
  )

  const cx = size.width / 2
  const cy = size.height / 2
  // Room under the outermost discs for their names.
  const usable = Math.min(size.width, size.height) / 2 - 40

  const nodes = useMemo<GraphNode[]>(
    () =>
      ventures.map((v, i) => {
        const [inner, outer] = BANDS[v.ring]
        const target = (inner + (outer - inner) * v.drift) * usable
        // Seed each venture on its own ring at golden-angle spacing. Arlo has
        // hundreds of people and the field fills itself; with tens of ventures
        // d3's default seed leaves a whole ring bunched into one arc, because
        // nothing pushes them around the circle once the radial force holds.
        const angle = i * 2.399963 - Math.PI / 2
        return {
          id: v.id,
          v,
          target,
          r: v.r,
          x: cx + target * Math.cos(angle),
          y: cy + target * Math.sin(angle),
        }
      }),
    [ventures, usable, cx, cy]
  )

  const nodeIndex = useMemo(() => new Map(nodes.map((n) => [n.id, n] as const)), [nodes])

  const links = useMemo<GraphLink[]>(
    () =>
      edges
        .filter((e) => nodeIndex.has(e.a) && nodeIndex.has(e.b))
        .map((e) => ({ source: e.a, target: e.b })),
    [edges, nodeIndex]
  )

  useEffect(() => {
    if (nodes.length === 0 || usable <= 0) return
    simRef.current?.stop()

    const sim = forceSimulation<GraphNode, GraphLink>(nodes)
      // Weak on purpose: a link should nudge two ventures together around
      // their ring, never drag either off the radius that carries its meaning.
      .force("link", forceLink<GraphNode, GraphLink>(links).id((d) => d.id).distance(70).strength(0.1))
      .force("charge", forceManyBody<GraphNode>().strength(-90).distanceMax(240))
      // The ring itself, strong enough to own the radial axis outright.
      .force("radial", forceRadial<GraphNode>((d) => d.target, cx, cy).strength(0.9))
      // Collide wider than the disc: each venture carries its name beneath.
      .force("collide", forceCollide<GraphNode>().radius((d) => d.r + 14).iterations(2))
      .alphaDecay(0.045)
      .on("tick", () => setTick((t) => (t + 1) % 1_000_000))

    // Under reduce-motion the layout is solved silently and painted once
    // instead of animating into place.
    if (reduced) {
      sim.stop()
      for (let i = 0; i < 220; i++) sim.tick()
      setTick((t) => t + 1)
    }

    simRef.current = sim
    return () => {
      sim.stop()
    }
  }, [nodes, links, cx, cy, usable, reduced])

  // Zoom and pan, with gestures that start on a node reserved for drag.
  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    const z = d3Zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.5, 3])
      .filter((event) => {
        const target = event.target as Element | null
        if (target?.closest?.(".orbit-node")) return false
        return !event.ctrlKey && event.button !== 2
      })
      .on("zoom", (event) => {
        const { x, y, k } = event.transform
        setTransform({ x, y, k })
      })
    d3Select(svg).call(z).on("dblclick.zoom", null)
    zoomRef.current = z
    return () => {
      d3Select(svg).on(".zoom", null)
    }
  }, [])

  // Drag pulls a node out of the field; releasing lets the radial force take
  // it back to the radius it actually belongs at.
  useEffect(() => {
    const sim = simRef.current
    const layer = layerRef.current
    if (!sim || !layer) return

    const nodeOf = (el: SVGGElement) => nodeIndex.get(el.dataset.id ?? "")

    const dragBehavior = d3Drag<SVGGElement, unknown>()
      .filter((event) => !event.ctrlKey && event.button !== 2)
      .on("start", function (event) {
        const n = nodeOf(this)
        if (!n) return
        if (!event.active) sim.alphaTarget(0.25).restart()
        n.fx = n.x ?? null
        n.fy = n.y ?? null
      })
      .on("drag", function (event) {
        const n = nodeOf(this)
        if (!n) return
        n.fx = event.x
        n.fy = event.y
      })
      .on("end", function (event) {
        const n = nodeOf(this)
        if (!n) return
        if (!event.active) sim.alphaTarget(0)
        n.fx = null
        n.fy = null
      })

    d3Select(layer).selectAll<SVGGElement, unknown>("g.orbit-node").call(dragBehavior)
  }, [nodeIndex])

  const recenter = useCallback(() => {
    const svg = svgRef.current
    if (!svg || !zoomRef.current) return
    d3Select(svg).call(zoomRef.current.transform, zoomIdentity)
  }, [])

  const onKey = useCallback(
    (e: KeyboardEvent<SVGGElement>, id: string) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault()
        onSelect(id)
      }
    },
    [onSelect]
  )

  const focus = hoveredId ?? selectedId
  const neighbours = useMemo(() => {
    if (!focus) return new Set<string>()
    const s = new Set<string>()
    for (const { a, b } of edges) {
      if (a === focus) s.add(b)
      else if (b === focus) s.add(a)
    }
    return s
  }, [focus, edges])

  const hovered = hoveredId ? nodeIndex.get(hoveredId) : null

  return (
    <div className="orbit" ref={containerRef}>
      <button className="orbit-reset" type="button" onClick={recenter}>
        Recentre
      </button>

      <svg
        ref={svgRef}
        width={size.width}
        height={size.height}
        className="orbit-svg"
        role="application"
        aria-label="Venture orbit"
      >
        <g ref={layerRef} transform={`translate(${transform.x},${transform.y}) scale(${transform.k})`}>
          {RINGS.map((s) => (
            <circle key={s} className="ring" data-ring={s} cx={cx} cy={cy} r={BANDS[s][1] * usable} />
          ))}

          <g className="edges">
            {mounted && links.map((l, i) => {
              const a = typeof l.source === "object" ? (l.source as GraphNode) : nodeIndex.get(String(l.source))
              const b = typeof l.target === "object" ? (l.target as GraphNode) : nodeIndex.get(String(l.target))
              if (!a || !b) return null
              const lit = focus !== null && (a.id === focus || b.id === focus)
              return (
                <line
                  key={i}
                  className="edge"
                  data-lit={lit || undefined}
                  x1={a.x ?? cx}
                  y1={a.y ?? cy}
                  x2={b.x ?? cx}
                  y2={b.y ?? cy}
                />
              )
            })}
          </g>

          <g className="orbit-you" transform={`translate(${cx},${cy})`}>
            <circle className="you-glow" r={44} />
            <circle className="you-dot" r={15} />
            <text className="you-label" dy="0.35em">
              YOU
            </text>
          </g>

          {mounted && nodes.map((n) => {
            const active = selectedId === n.id || hoveredId === n.id
            const linked = !active && neighbours.has(n.id)
            return (
              <g
                key={n.id}
                data-id={n.id}
                className="orbit-node"
                data-active={active || undefined}
                data-linked={linked || undefined}
                data-ring={n.v.ring}
                transform={`translate(${n.x ?? cx},${n.y ?? cy})`}
                role="button"
                tabIndex={0}
                aria-label={`${n.v.name}, last touched ${n.v.age}${n.v.quiet ? ", gone quiet" : ""}`}
                onClick={() => onSelect(n.id)}
                onKeyDown={(e) => onKey(e, n.id)}
                onMouseEnter={() => setHoveredId(n.id)}
                onMouseLeave={() => setHoveredId((id) => (id === n.id ? null : id))}
              >
                {n.v.quiet && <circle className="node-halo" r={n.r + Math.max(3, n.r * 0.3)} />}
                <circle className="node-dot" r={n.r} />
                <text className="node-initials" dy="0.35em">
                  {n.v.initials}
                </text>
                <text className="node-name" y={n.r + (n.v.quiet ? 16 : 13)}>
                  {n.v.name}
                </text>
              </g>
            )
          })}
        </g>
      </svg>

      {hovered && (
        <div
          className="orbit-tip"
          style={{
            left: (hovered.x ?? cx) * transform.k + transform.x,
            top: (hovered.y ?? cy) * transform.k + transform.y,
            transform: `translate(-50%, calc(-100% - ${(hovered.r + 10) * transform.k}px))`,
          }}
        >
          <span className="tip-name">{hovered.v.name}</span>
          <span className="tip-sub">
            {hovered.v.age === "never" ? "No activity in the ledger" : `Last touched ${hovered.v.age}`} ·{" "}
            {hovered.v.events_30d} this month
          </span>
        </div>
      )}

      <ul className="orbit-legend">
        <li>Inner ring: this week</li>
        <li>Outer ring: drifting</li>
        <li>Halo: gone quiet</li>
        <li>Line: same days</li>
      </ul>
    </div>
  )
}
