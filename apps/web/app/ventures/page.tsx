import Roster from "../../components/ventures/Roster"
import { readRoster } from "../../lib/data"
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
  if ("error" in view) {
    const detail = view.error.replace(/^ventures\.yml has an error: /, "")
    return (
      <div className="page">
        <h1 className="lede">
          ventures.yml <em className="is-quiet">has an error</em>.
        </h1>
        <p className="r-error">
          <code>{detail}</code>
        </p>
        <p className="r-sub">
          Orbit will not write to it until it parses again. Fix it by hand in ~/.orbit/ventures.yml and this page follows.
        </p>
      </div>
    )
  }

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
        being read.
      </p>
      <Roster rows={view.rows} unclaimed={view.unclaimed} root={view.root} now={view.now} />
    </div>
  )
}
