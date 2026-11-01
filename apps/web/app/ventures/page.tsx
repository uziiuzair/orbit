import GaMapping from "../../components/ventures/GaMapping"
import GroupingSuggestion from "../../components/ventures/GroupingSuggestion"
import Roster from "../../components/ventures/Roster"
import VenturesError from "../../components/ventures/VenturesError"
import { readRoster } from "../../lib/data"
import { agoText } from "../../lib/issue-view"
import "../../components/venture/venture.css"
import "../../components/ventures/roster.css"

export const dynamic = "force-dynamic"

/**
 * The Ventures page: the founder choosing what the orbit tracks, with every
 * venture's last six months beside its switch (the roster, direction B).
 */
export default function VenturesPage() {
  const view = readRoster()
  if (!view) {
    return (
      <div className="page">
        <h1 className="lede">
          No ventures.yml yet. Run <code>orbit init</code>.
        </h1>
      </div>
    )
  }
  if ("error" in view) return <VenturesError error={view.error} />

  const tracked = view.rows.filter((r) => r.track).length
  return (
    <div className="page r-page">
      {view.rows.length === 0 ? (
        <h1 className="lede">Nothing in your orbit yet.</h1>
      ) : (
        <h1 className="lede">
          Tracking{" "}
          <em>
            {tracked} of {view.rows.length}
          </em>
          . Six months at a glance.
        </h1>
      )}
      <p className="r-sub">
        Each ribbon is a fortnight per cell. Turning a venture off keeps its history; it just leaves the orbit and stops
        being read.{" "}
        {view.checked_at ? `Orbit last checked your repos ${agoText(view.checked_at, new Date(view.now))}.` : "Orbit has not checked your repos yet."}
      </p>
      <Roster rows={view.rows} unclaimed={view.unclaimed} root={view.root} now={view.now} />
      {view.grouping && <GroupingSuggestion grouping={view.grouping} />}
      <GaMapping rows={view.ga} ventures={view.rows.map((r) => ({ id: r.id, name: r.name }))} />
    </div>
  )
}
