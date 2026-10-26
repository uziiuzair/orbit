"use client"

import { useState, useTransition } from "react"
import { confirmGaProperty } from "../../app/ventures/actions"
import type { GaRow } from "../../lib/data"

/**
 * Under the roster: each Google Analytics property the account can read, with
 * the venture it belongs to. A guess from the property's site is pre-selected
 * but writes nothing; only Confirm puts it in ventures.yml. The list comes
 * from the last GA collect, so the page never waits on Google.
 */
export default function GaMapping({ rows, ventures }: { rows: GaRow[] | null; ventures: { id: string; name: string }[] }) {
  return (
    <section className="r-ga" aria-labelledby="r-ga-label">
      <h2 className="r-label" id="r-ga-label">
        Google Analytics {rows && <span className="r-label-count">{rows.length}</span>}
        <span className="r-label-note">Which property is which venture&rsquo;s traffic</span>
      </h2>
      {rows === null ? (
        <p className="r-ga-connect">
          <b>Connect Google Analytics</b> by running <code>orbit connect ga</code>. Your properties appear here after
          the next nightly run, or straight away with <code>orbit run snapshot</code>.
        </p>
      ) : rows.length === 0 ? (
        <p className="r-ga-connect">The connected Google account has no Analytics properties it can read.</p>
      ) : (
        <Properties rows={rows} ventures={ventures} />
      )}
    </section>
  )
}

function Properties({ rows, ventures }: { rows: GaRow[]; ventures: { id: string; name: string }[] }) {
  const [pending, startTransition] = useTransition()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  // The founder's pick per property, until confirmed; absent means the row's own venture.
  const [picks, setPicks] = useState<Record<string, string | null>>({})
  const nameOf = (id: string | null) => ventures.find((v) => v.id === id)?.name ?? id

  const confirm = (property: string, venture: string | null) => {
    setBusy(property)
    setError(null)
    startTransition(async () => {
      try {
        await confirmGaProperty(property, venture)
        setPicks(({ [property]: _, ...rest }) => rest)
      } catch (e) {
        setError((e as Error).message)
      } finally {
        setBusy(null)
      }
    })
  }

  return (
    <>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <ul className="r-roster">
        {rows.map((p) => {
          const pick = p.id in picks ? picks[p.id]! : p.venture
          // Nothing to write when the pick is what ventures.yml already says.
          const settled = p.confirmed ? pick === p.venture : pick === null
          const status =
            busy === p.id
              ? "saving"
              : p.confirmed
                ? `confirmed for ${nameOf(p.venture)}`
                : p.venture
                  ? "suggested from its site"
                  : "no venture matched"
          return (
            <li key={p.id} className="r-ga-row">
              <div className="r-name">
                <span>{p.name}</span>
                <small>{p.website ?? p.id}</small>
              </div>
              <span className="r-status" data-tone={!p.confirmed && p.venture ? "time" : undefined}>
                {status}
              </span>
              <select
                className="r-input"
                value={pick ?? ""}
                disabled={pending}
                aria-label={`Venture for ${p.name}`}
                onChange={(e) => setPicks({ ...picks, [p.id]: e.target.value || null })}
              >
                <option value="">Not a venture</option>
                {ventures.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
              <button type="button" className="ghost r-add" disabled={pending || settled} onClick={() => confirm(p.id, pick)}>
                Confirm
              </button>
            </li>
          )
        })}
      </ul>
    </>
  )
}
