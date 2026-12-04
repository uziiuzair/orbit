import Link from "next/link"
import { leftOffHeadline, longDate, touchedDay, type LeftOff as LeftOffData } from "../lib/left-off"

const time = (ts: string) =>
  new Date(ts).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).toLowerCase()

/** Where you left off, set as a column of prose: no boxes, a rule between ventures. */
export default function LeftOff({ data }: { data: LeftOffData }) {
  if (data.entries.length === 0) {
    return (
      <section className="left-off" aria-label="Where you left off">
        <header className="view-head">
          <span>Where you left off</span>
        </header>
        <p className="lo-empty">No tracked venture has recent activity yet.</p>
      </section>
    )
  }
  const h = leftOffHeadline(data.label, data.entries.length, data.hours)
  const note = data.hours !== null ? `Last ${data.hours} hours` : data.label === "Yesterday" ? `Yesterday, ${longDate(data.date)}` : longDate(data.date)
  return (
    <section className="left-off" aria-label="Where you left off">
      <header className="view-head">
        <span>Where you left off</span>
        <span className="view-head-note">{note}</span>
      </header>
      <h2 className="lo-headline">
        {h.before}
        <em>{h.hot}</em>
        {h.after}
      </h2>
      <div className="lo-cols">
        {data.entries.map((e) => (
          <article key={e.id} className="lo-entry" data-state={e.state}>
            <p className="lo-did">
              <Link className="lo-run" href={`/v/${e.id}`}>
                {e.name}.
              </Link>{" "}
              {e.did ?? (e.state === "failed" ? "Briefing failed; its page says why." : "Briefing on its way.")}
            </p>
            {e.next && (
              <p className="lo-next">
                <span className="lo-next-label">Next</span> {e.next}
              </p>
            )}
            <p className="lo-meta">
              Last touched {data.hours !== null ? `${touchedDay(e.last_ts)} ` : ""}{time(e.last_ts)} · {e.events} {e.events === 1 ? "change" : "changes"}
            </p>
          </article>
        ))}
      </div>
    </section>
  )
}
