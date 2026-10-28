import { BANDS, type Ring } from "../../lib/orbit-layout.ts"

/**
 * Where a venture sits on the orbit, at 26px: you at the centre, the venture
 * at its ring's radius plus drift, as on the dashboard (lib/orbit-layout).
 * Radius is the meaning; the angle only spreads ventures apart, so it is a
 * stable hash of the id rather than the dashboard's settled force layout,
 * which moves whenever the set of ventures changes. An untracked venture is
 * off the orbit: a dashed boundary with nothing on it.
 */

const SIZE = 26
const C = SIZE / 2
const BOUNDARY = 12
// Band fractions mapped so the week ring clears the centre dot and the
// drifting ring grazes the boundary, as drift should.
const INNER = 3
const SPREAD = 8

function angleFor(id: string): number {
  let h = 2166136261
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619)
  return ((h >>> 0) / 2 ** 32) * Math.PI * 2
}

export default function OrbitMark({
  id,
  ring,
  drift,
  quiet,
  track,
  silent,
}: {
  id: string
  ring: Ring
  drift: number
  quiet: boolean
  track: boolean
  /** Never active, or past the quarter ring: drawn in ink, not the accent. */
  silent: boolean
}) {
  if (!track) {
    return (
      <svg className="r-mark" viewBox={`0 0 ${SIZE} ${SIZE}`} aria-hidden>
        <circle className="r-mark-bound" data-off cx={C} cy={C} r={BOUNDARY} />
      </svg>
    )
  }
  const [lo, hi] = BANDS[ring]
  const r = INNER + (lo + (hi - lo) * drift) * SPREAD
  const a = angleFor(id)
  const tone = quiet ? "time" : silent ? "silent" : "live"
  // Rounded: Node and the browser can disagree in the last digit of cos and sin, and the
  // server-rendered attribute then fails hydration.
  const at = (n: number) => Math.round(n * 1000) / 1000
  return (
    <svg className="r-mark" viewBox={`0 0 ${SIZE} ${SIZE}`} aria-hidden>
      <circle className="r-mark-bound" cx={C} cy={C} r={BOUNDARY} />
      <circle className="r-mark-you" cx={C} cy={C} r={2} />
      <circle className="r-mark-dot" data-tone={tone} cx={at(C + r * Math.cos(a))} cy={at(C + r * Math.sin(a))} r={2.5} />
    </svg>
  )
}
