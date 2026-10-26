import DaylineBackground from "../components/dayline/DaylineBackground"
import Dashboard from "../components/Dashboard"
import { readOrbit } from "../lib/data"
import { age, daysSince, headline, place } from "../lib/orbit-layout"

export const dynamic = "force-dynamic"

export default function Home() {
  const data = readOrbit()
  const placed = data ? place(data) : []
  const lede = data ? headline(placed) : null
  const now = new Date()

  return (
    <DaylineBackground mood="violet">
      <div className="app">
        <nav className="rail">
          <p className="wordmark">orbit</p>
          <div className="lenses">
            <a className="lens" href="/" aria-current="page">
              Orbit
            </a>
          </div>
          {data && (
            <div className="railfoot">
              <span>
                <strong className="tabular">{data.ledger.events.toLocaleString()}</strong> events in the ledger
              </span>
              {data.ledger.unknown > 0 && (
                <span>
                  <strong className="tabular">{data.ledger.unknown.toLocaleString()}</strong> unattributed
                </span>
              )}
              <span>
                {data.ledger.last_collect?.finished_at
                  ? `Collected ${age(daysSince(data.ledger.last_collect.finished_at, now))}`
                  : "Never collected"}
              </span>
            </div>
          )}
        </nav>

        <main className="main">
          {!data ? (
            <p className="lede">
              No ledger yet. Run <code>orbit init</code> then <code>orbit run all</code>.
            </p>
          ) : (
            <>
              <p className="lede">
                {lede!.before}
                {lede!.hot === "orbit run all" ? <code>{lede!.hot}</code> : lede!.hot && <em>{lede!.hot}</em>}
                {lede!.after}
              </p>
              <Dashboard ventures={placed} edges={data.edges} />
            </>
          )}
        </main>
      </div>
    </DaylineBackground>
  )
}
