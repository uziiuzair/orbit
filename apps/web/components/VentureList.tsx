"use client"

import { useState, useTransition } from "react"
import { setTrack, trackRepo } from "../app/ventures/actions"

interface Row {
  id: string
  name: string
  folders: string[]
  track: boolean
  age: string
}

/**
 * Tracked ventures are collected and drawn; untracked ones keep their rules
 * and history but leave the orbit. Turning one on, or adding a repo, runs a
 * collect, which takes a few seconds, so the row says so while it works.
 */
export default function VentureList({ rows, unclaimed, root }: { rows: Row[]; unclaimed: string[]; root: string }) {
  const [pending, startTransition] = useTransition()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const run = (key: string, fn: () => Promise<void>) => {
    setBusy(key)
    setError(null)
    startTransition(async () => {
      try {
        await fn()
      } catch (e) {
        setError((e as Error).message)
      } finally {
        setBusy(null)
      }
    })
  }

  return (
    <>
      {error && <p className="form-error">{error}</p>}

      <header className="view-head">
        <span>Ventures</span>
        <span className="view-head-note">From ~/.orbit/ventures.yml</span>
      </header>
      <ul className="projects">
        {rows.map((r) => {
          const working = busy === r.id
          return (
            <li key={r.id} className="project" data-off={!r.track || undefined}>
              <span className="project-name">{r.name}</span>
              <span className="project-folders">{r.folders.join("  ")}</span>
              <span className="project-age">{working && !r.track ? "Collecting" : r.age}</span>
              <button
                type="button"
                className="switch"
                role="switch"
                aria-checked={r.track}
                aria-label={`Track ${r.name}`}
                disabled={pending}
                onClick={() => run(r.id, () => setTrack(r.id, !r.track))}
              >
                <span />
              </button>
            </li>
          )
        })}
      </ul>

      {unclaimed.length > 0 && (
        <>
          <header className="view-head">
            <span>Not tracked yet</span>
            <span className="view-head-note">Git repos in {root} that no venture claims</span>
          </header>
          <ul className="projects">
            {unclaimed.map((f) => (
              <li key={f} className="project" data-off>
                <span className="project-name">{f}</span>
                <span className="project-folders">
                  {root}/{f}
                </span>
                <span className="project-age">{busy === f ? "Collecting" : ""}</span>
                <button type="button" className="ghost" disabled={pending} onClick={() => run(f, () => trackRepo(f))}>
                  Track
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  )
}
