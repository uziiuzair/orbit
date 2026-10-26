"use client"

import { useState } from "react"
import type { OrbitEdge } from "@orbit/db"
import type { PlacedVenture } from "../lib/orbit-layout"
import Orbit from "./Orbit"

const TYPE_LABEL: Record<string, string> = {
  "git.commit": "Commit",
}

/** The orbit and its dossier: a map on the left, one hairline, the selected venture on the right. */
export default function Dashboard({ ventures, edges }: { ventures: PlacedVenture[]; edges: OrbitEdge[] }) {
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selected = ventures.find((v) => v.id === selectedId) ?? null

  return (
    <div className="orbit-body">
      <div className="view-col">
        <header className="view-head">
          <span>The orbit</span>
          <span className="view-head-note">Distance = recency · Drift = silence</span>
        </header>
        <Orbit ventures={ventures} edges={edges} selectedId={selectedId} onSelect={setSelectedId} />
      </div>
      <aside className="orbit-side">
        <Dossier v={selected} />
      </aside>
    </div>
  )
}

function Dossier({ v }: { v: PlacedVenture | null }) {
  if (!v) {
    return (
      <div className="dossier is-empty">
        <p className="eyebrow-plain">No venture selected</p>
        <p>
          Distance from the centre is how recently you worked on it. The inner ring is this week, the outer ring is
          everything you have not touched in three months.
        </p>
        <p>A halo means a venture had momentum and has gone quiet. A line joins ventures you work on the same days.</p>
      </div>
    )
  }

  return (
    <div className="dossier">
      <h2 className="dossier-name">{v.name}</h2>
      <p className="dossier-role">
        {v.age === "never" ? "No activity in the ledger yet" : `Last touched ${v.age}`}
        {v.status !== "active" && ` · ${v.status}`}
        {v.quiet && <span className="dossier-quiet"> · gone quiet</span>}
      </p>

      <dl className="facts">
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
          <dd className="tabular">{v.events_total}</dd>
        </div>
        {v.first_ts && (
          <div>
            <dt>First seen</dt>
            <dd className="tabular">{v.first_ts.slice(0, 10)}</dd>
          </div>
        )}
      </dl>

      {v.recent.length > 0 && (
        <>
          <p className="eyebrow-plain">Last activity</p>
          <ol className="recent">
            {v.recent.map((e) => (
              <li key={e.event_id}>
                <span className="recent-title">{e.title || TYPE_LABEL[e.type] || e.type}</span>
                <span className="recent-meta">
                  {TYPE_LABEL[e.type] ?? e.type} · {e.age}
                </span>
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  )
}
