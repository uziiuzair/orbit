"use client"

import { useRouter } from "next/navigation"
import { useState, useTransition, type MouseEvent } from "react"
import { startDig } from "../../app/v/[id]/actions"
import type { WaitingItem } from "../../lib/venture-view"
import { openIssue } from "./IssuePanel"
import { runFix } from "./IssueFix"
import { SourceList } from "./Source"

/**
 * The most important block on the page: what costs something to ignore. Each
 * item is a bold title, a line of context, and where it came from, behind a
 * time-accent dot because every one of them is something still open. Git's
 * facts come first, then the briefing's items; both carry their sources.
 *
 * A tracked item opens its panel (History, Dig, Fix) from anywhere on the row,
 * and carries two quiet text buttons on the right. An agent item from a brief
 * written before issue tracking has no issue yet: no buttons, no panel, until
 * the next briefing records it.
 */
export default function Waiting({
  ventureId,
  items,
  checked,
  repo,
}: {
  ventureId: string
  items: WaitingItem[]
  checked: boolean
  repo: boolean
}) {
  return (
    <section className="v-section v-waiting" aria-labelledby="v-waiting-label">
      <h2 className="v-label" id="v-waiting-label">
        Waiting on you
        {items.length > 0 && <span className="v-label-count tabular">{items.length}</span>}
      </h2>
      {!checked ? (
        <p className="v-empty">Nothing to check yet: none of this venture&rsquo;s folders is a git repository.</p>
      ) : items.length === 0 ? (
        <p className="v-clear">
          <i className="v-clear-dot" aria-hidden />
          <span>
            <em>All clear.</em>{" "}
            {repo
              ? "Everything is pushed and committed, and no worktree is left over."
              : "The briefing found nothing waiting on you."}
          </span>
        </p>
      ) : (
        <ul className="v-wait">
          {items.map((item) => (
            <Row key={item.key} ventureId={ventureId} item={item} />
          ))}
        </ul>
      )}
    </section>
  )
}

function Row({ ventureId, item }: { ventureId: string; item: WaitingItem }) {
  const router = useRouter()
  const [busy, setBusy] = useState<"dig" | "fix" | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [, startTransition] = useTransition()
  const issueId = item.issueId

  const body = (
    <>
      <strong>{item.title}</strong>
      <small>{item.context}</small>
    </>
  )
  if (!issueId) {
    return (
      <li data-kind={item.kind}>
        <i className="v-wait-dot" aria-hidden />
        <div>
          {body}
          <SourceList sources={item.sources} />
        </div>
      </li>
    )
  }

  // Anywhere on the row opens the panel, except its own controls: the source markers,
  // their links, and the Dig and Fix buttons.
  const onRow = (e: MouseEvent<HTMLLIElement>) => {
    if ((e.target as HTMLElement).closest("a, button, .v-src")) return
    openIssue(router, issueId)
  }

  const dig = (e: MouseEvent) => {
    e.stopPropagation()
    setError(null)
    setBusy("dig")
    startTransition(async () => {
      try {
        const r = await startDig(ventureId, issueId)
        if (r.ok) openIssue(router, issueId, "dig")
        else setError(r.error)
      } catch {
        setError("Orbit did not answer. Check that it is running, then try again.")
      } finally {
        setBusy(null)
      }
    })
  }

  const fix = (e: MouseEvent) => {
    e.stopPropagation()
    setError(null)
    setBusy("fix")
    startTransition(async () => {
      // The outcome, or the reason it failed, is shown in the panel's Fix section.
      await runFix(ventureId, issueId)
      setBusy(null)
      openIssue(router, issueId, "fix")
    })
  }

  return (
    <li data-kind={item.kind} data-issue={issueId} className="v-wait-row" onClick={onRow}>
      <i className="v-wait-dot" aria-hidden />
      <div>
        <button type="button" className="v-wait-open" data-issue-open={issueId} onClick={() => openIssue(router, issueId)}>
          {body}
        </button>
        <SourceList sources={item.sources} />
        {error && (
          <p className="v-wait-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <span className="v-wait-acts">
        <button type="button" className="v-act" onClick={dig} disabled={busy !== null}>
          Dig
        </button>
        <button type="button" className="v-act" onClick={fix} disabled={busy !== null}>
          Fix
        </button>
      </span>
    </li>
  )
}
