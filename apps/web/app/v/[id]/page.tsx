import Link from "next/link"
import { notFound } from "next/navigation"
import type { TimelineEvent } from "@orbit/db"
import { readVenture } from "../../../lib/data"
import { age, daysSince, isQuiet } from "../../../lib/orbit-layout"

export const dynamic = "force-dynamic"

const TYPE_LABEL: Record<string, string> = { "git.commit": "Commit" }

/** Group newest-first events under their local calendar day. */
function byDay(events: TimelineEvent[]): Array<[string, TimelineEvent[]]> {
  const days = new Map<string, TimelineEvent[]>()
  for (const e of events) {
    const label = new Date(e.ts).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" })
    days.set(label, [...(days.get(label) ?? []), e])
  }
  return [...days]
}

function repoOf(e: TimelineEvent): string | null {
  return e.subject?.split("/").filter(Boolean).at(-1) ?? null
}

export default async function VenturePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const detail = readVenture(id)
  if (!detail) notFound()
  const { venture: v, config, timeline } = detail
  const now = new Date(detail.now)
  const d = daysSince(v.last_ts, now)
  const quiet = isQuiet(d, v.events_90d)

  return (
    <div className="page">
      <Link className="ghost back" href="/">
        Back to the orbit
      </Link>

      <h1 className="lede venture-name">{v.name}</h1>
      <p className="venture-sub">
        {v.last_ts ? `Last touched ${age(d)}` : "No activity in the ledger yet"}
        {quiet && <span className="is-quiet"> · gone quiet</span>}
        {config && !config.track && " · not tracked"}
      </p>

      <dl className="stats">
        <div>
          <dt>This week</dt>
          <dd className="tabular">{v.events_7d}</dd>
        </div>
        <div>
          <dt>This month</dt>
          <dd className="tabular">{v.events_30d}</dd>
        </div>
        <div>
          <dt>Last 90 days</dt>
          <dd className="tabular">{v.events_90d}</dd>
        </div>
        <div>
          <dt>All time</dt>
          <dd className="tabular">{v.events_total.toLocaleString()}</dd>
        </div>
        <div>
          <dt>First seen</dt>
          <dd className="tabular">{v.first_ts?.slice(0, 10) ?? "never"}</dd>
        </div>
      </dl>

      {config && config.folders.length > 0 && (
        <p className="venture-folders">
          {config.folders.map((f) => (
            <code key={f}>{f}</code>
          ))}
        </p>
      )}

      <header className="view-head">
        <span>Timeline</span>
        <span className="view-head-note">
          {timeline.length < v.events_total ? `Latest ${timeline.length} of ${v.events_total.toLocaleString()}` : "Everything in the ledger"}
        </span>
      </header>

      {timeline.length === 0 ? (
        <p className="empty-line">Nothing attributed to {v.name} yet.</p>
      ) : (
        <div className="timeline">
          {byDay(timeline).map(([day, events]) => (
            <section key={day} className="tl-day">
              <h2 className="tl-date">{day}</h2>
              <ol>
                {events.map((e) => (
                  <li key={e.event_id} className="tl-item">
                    <span className="tl-time tabular">
                      {new Date(e.ts).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}
                    </span>
                    <span className="tl-body">
                      <span className="tl-title">{e.title || TYPE_LABEL[e.type] || e.type}</span>
                      <span className="tl-meta">
                        {TYPE_LABEL[e.type] ?? e.type}
                        {repoOf(e) && ` · ${repoOf(e)}`}
                        {e.type === "git.commit" && ` · ${e.source_ref.slice(0, 7)}`}
                      </span>
                    </span>
                  </li>
                ))}
              </ol>
            </section>
          ))}
        </div>
      )}
    </div>
  )
}
