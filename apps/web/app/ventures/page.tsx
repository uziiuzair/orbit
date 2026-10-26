import VentureList from "../../components/VentureList"
import { readProjects } from "../../lib/data"
import { age, daysSince } from "../../lib/orbit-layout"

export const dynamic = "force-dynamic"

export default function VenturesPage() {
  const view = readProjects()
  if (!view) {
    return (
      <p className="lede">
        No ventures.yml yet. Run <code>orbit init</code>.
      </p>
    )
  }
  const now = new Date(view.now)
  const tracked = view.ventures.filter((v) => v.track).length
  const rows = view.ventures
    .map((v) => ({
      id: v.id,
      name: v.name,
      folders: v.folders,
      track: v.track,
      age: v.last_ts ? age(daysSince(v.last_ts, now)) : "never",
      last_ts: v.last_ts,
    }))
    .sort((a, b) => (b.last_ts ?? "").localeCompare(a.last_ts ?? ""))

  return (
    <div className="page">
      <h1 className="lede">
        The orbit tracks <em>{tracked === 1 ? "one venture" : `${tracked} ventures`}</em> of {view.ventures.length}.
      </h1>
      <VentureList rows={rows} unclaimed={view.unclaimed} root={view.root} />
    </div>
  )
}
