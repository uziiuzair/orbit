import Dashboard from "../components/Dashboard"
import VenturesError from "../components/ventures/VenturesError"
import LeftOff from "../components/LeftOff"
import { readLeftOff, readOrbit } from "../lib/data"
import { headline, place } from "../lib/orbit-layout"

export const dynamic = "force-dynamic"

export default function Home() {
  const data = readOrbit()
  if (!data) {
    return (
      <p className="lede">
        No ledger yet. Run <code>orbit init</code> then <code>orbit run all</code>.
      </p>
    )
  }
  if ("error" in data) return <VenturesError error={data.error} />
  const placed = place(data)
  const lede = headline(placed)
  const leftOff = readLeftOff()
  const left = leftOff && !("error" in leftOff) ? leftOff : null
  return (
    <div className="page-fill">
      <p className="lede">
        {lede.before}
        {lede.hot === "orbit run all" ? <code>{lede.hot}</code> : lede.hot && <em>{lede.hot}</em>}
        {lede.after}
      </p>
      <div className="home">
        <Dashboard ventures={placed} edges={data.edges} recent={left?.entries.map((e) => e.id) ?? []} />
        {left && <LeftOff data={left} />}
      </div>
    </div>
  )
}
