"use client"

import { useState, useTransition } from "react"
import { dismissGrouping, moveFolderAction } from "../../app/ventures/actions"
import type { Grouping } from "../../lib/data"
import Source from "../venture/Source"

const folderName = (f: string) => f.replace(/\/+$/, "").split("/").at(-1) || f

/**
 * One line under the roster when the agent thinks a folder belongs to another
 * venture. Nothing changes until the founder accepts, and accepting is the
 * same comment-preserving move the folder editor makes. Dismissing remembers
 * the proposal so it does not return with the next brief.
 */
export default function GroupingSuggestion({ grouping: g }: { grouping: Grouping }) {
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)

  const act = (fn: () => Promise<void>) => {
    setError(null)
    startTransition(async () => {
      try {
        await fn()
      } catch (e) {
        setError((e as Error).message)
      }
    })
  }

  return (
    <section className="r-suggest" aria-labelledby="r-suggest-label">
      <i className="r-suggest-mark" aria-hidden />
      <div className="r-suggest-body">
        <p className="r-suggest-line" id="r-suggest-label">
          <span className="r-suggest-kicker">Suggestion</span>
          <strong>
            <code>{folderName(g.folder)}</code> looks like part of {g.to_name}
          </strong>
          <span className="r-suggest-from">, not {g.from_name}.</span>
        </p>
        <p className="r-suggest-reason">
          {g.reason}
          <Source sources={g.sources} />
        </p>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="r-suggest-actions">
        <button type="button" className="r-suggest-accept" disabled={pending} onClick={() => act(() => moveFolderAction(g.folder, g.from, g.to))}>
          {pending ? "Moving" : `Move to ${g.to_name}`}
        </button>
        <button type="button" className="ghost" disabled={pending} onClick={() => act(() => dismissGrouping(g.folder, g.to))}>
          Dismiss
        </button>
      </div>
    </section>
  )
}
