"use client"

import { useRouter } from "next/navigation"
import { useEffect, useRef, useState, useTransition } from "react"
import { digStatus, startDig } from "../../app/v/[id]/actions"
import type { DigView } from "../../lib/data"
import { SourceList } from "./Source"

type Status = "idle" | "queued" | "running"

const POLL_MS = 3_000
const NO_ANSWER = "Orbit did not answer. Check that it is running, then try again."

/**
 * The Dig section: the latest Dig (where it stands, what happened lately, the next
 * step, each with its sources underneath), or one line on what Dig does. While a Dig
 * waits its turn or runs, the section says so and polls; when it lands, the page is
 * re-read so the new Dig and its History line appear.
 */
export default function IssueDig({
  ventureId,
  issueId,
  initial,
  latest,
  age,
  intro,
  resolved,
  failure,
}: {
  ventureId: string
  issueId: string
  initial: Status
  latest: DigView | null
  /** How long ago the latest Dig was made, formatted on the server. */
  age: string | null
  intro: string
  resolved: boolean
  /** Why the latest Dig run did not finish, when none has landed since; written on the server. */
  failure: string | null
}) {
  const router = useRouter()
  const [status, setStatus] = useState<Status>(initial)
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()
  const wasBusy = useRef(initial !== "idle")

  useEffect(() => setStatus(initial), [initial])

  useEffect(() => {
    if (status === "idle") {
      if (wasBusy.current) {
        wasBusy.current = false
        router.refresh()
      }
      return
    }
    wasBusy.current = true
    let live = true
    const t = setInterval(async () => {
      try {
        const next = await digStatus(issueId)
        if (live) setStatus(next)
      } catch {
        // A missed poll is retried on the next tick.
      }
    }, POLL_MS)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [status, issueId, router])

  const dig = () => {
    setError(null)
    startTransition(async () => {
      try {
        const r = await startDig(ventureId, issueId)
        if (r.ok) setStatus((s) => (s === "idle" ? "queued" : s))
        else setError(r.error)
      } catch {
        setError(NO_ANSWER)
      }
    })
  }

  const busy = status !== "idle"
  const d = latest?.valid

  return (
    <section className="ip-section" aria-labelledby="issue-dig">
      <h3 className="v-label ip-head" id="issue-dig">
        Dig
        {d && age && <span className="ip-head-note">{age}</span>}
      </h3>
      <div role="status" aria-live="polite">
        {status === "queued" && (
          <p className="ip-progress">
            <i className="v-status-dot" data-busy aria-hidden />
            Waiting for the current briefing to finish.
          </p>
        )}
        {status === "running" && (
          <p className="ip-progress">
            <i className="v-status-dot" data-busy aria-hidden />
            Digging...
          </p>
        )}
      </div>
      {d && latest ? (
        <div className="ip-dig">
          {d.status_line.text && <p className="ip-standing">{d.status_line.text}</p>}
          <SourceList sources={latest.refs.status_line} />
          {d.status === "looks_done" && !resolved && <p className="ip-quiet">Dig thinks this is done; the next briefing will confirm.</p>}
          {d.latest.map((p, i) => (
            <div key={i} className="ip-para">
              <p className="ip-prose">{p.text}</p>
              <SourceList sources={latest.refs.latest[i] ?? []} />
            </div>
          ))}
          {d.next_step && (
            <div className="ip-para">
              <p className="ip-prose">
                <span className="ip-runin">Next</span> {d.next_step.text}
              </p>
              <SourceList sources={latest.refs.next_step} />
            </div>
          )}
        </div>
      ) : (
        !busy && <p className="ip-prose">{intro}</p>
      )}
      {failure && !busy && !error && <p className="ip-alert">{failure}</p>}
      {error && (
        <p className="ip-alert" role="alert">
          {error}
        </p>
      )}
      <p className="ip-actions">
        <button type="button" className="ghost" onClick={dig} disabled={busy || pending}>
          {d ? "Dig again" : "Dig"}
        </button>
      </p>
    </section>
  )
}
