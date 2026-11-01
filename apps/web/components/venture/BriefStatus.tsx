"use client"

import { useRouter } from "next/navigation"
import { useEffect, useRef, useState, useTransition } from "react"
import { queueStatus, refreshBriefing } from "../../app/v/[id]/actions"
import { noDash } from "../../lib/no-dash"

type Status = "idle" | "queued" | "running"

const POLL_MS = 4000
const TICK_MS = 30_000
const REASON_MAX = 140

/** "just now", "6 min ago", "3 h ago", "2 days ago": how old the briefing is, as in "read 6 min ago". */
export function sinceText(fromIso: string, nowMs: number): string {
  const min = Math.max(0, Math.round((nowMs - Date.parse(fromIso)) / 60_000))
  if (min < 1) return "just now"
  if (min < 60) return `${min} min ago`
  const h = Math.round(min / 60)
  if (h < 36) return `${h} h ago`
  const d = Math.round(h / 24)
  return `${d} ${d === 1 ? "day" : "days"} ago`
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/**
 * How fresh the briefing is and what the agent is doing about it, beside the
 * breadcrumb: when it was read and from how many reads, whether git has moved
 * since, when Orbit last checked for commits, a failed last refresh, and the
 * Refresh control. While a run is
 * queued or running it polls the queue, and reloads the page the moment the
 * run finishes, so the new briefing appears without a click.
 */
export default function BriefStatus({
  id,
  tracked,
  now,
  briefAt,
  reads,
  dropped,
  newEvents,
  failed,
  runningSince,
  initial,
  checkedAt,
}: {
  id: string
  tracked: boolean
  /** The server's clock at render, so the first paint matches on both sides. */
  now: string
  briefAt: string | null
  reads: number
  dropped: number
  newEvents: number
  failed: { at: string; error: string } | null
  runningSince: string | null
  initial: Status
  /** When Orbit last read this venture's repos, so a quiet page reads as quiet, not stalled. */
  checkedAt: string | null
}) {
  const router = useRouter()
  const [status, setStatus] = useState<Status>(initial)
  const [clock, setClock] = useState(() => Date.parse(now))
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()
  const wasBusy = useRef(initial !== "idle")

  useEffect(() => setStatus(initial), [initial])

  useEffect(() => {
    setClock(Date.now())
    const t = setInterval(() => setClock(Date.now()), TICK_MS)
    return () => clearInterval(t)
  }, [])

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
        const next = await queueStatus(id)
        if (live) setStatus(next)
      } catch {
        // A missed poll is retried on the next tick.
      }
    }, POLL_MS)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [status, id, router])

  const refresh = () => {
    setError(null)
    startTransition(async () => {
      try {
        const r = await refreshBriefing(id)
        if (r.ok) setStatus("queued")
        else setError(r.error)
      } catch {
        setError("Orbit did not answer. Check that it is running, then try again.")
      }
    })
  }

  const busy = status !== "idle"
  const reason = failed ? noDash(failed.error.replace(/\s+/g, " ").trim()) : ""
  const shortReason = reason.length > REASON_MAX ? reason.slice(0, REASON_MAX - 1).trimEnd() + "…" : reason

  return (
    <div className="v-status" role="status" aria-live="polite">
      {busy ? (
        <span className="v-status-line" data-tone="time">
          <i className="v-status-dot" data-busy aria-hidden />
          Preparing your briefing
          {status === "running" && runningSince ? `, started ${sinceText(runningSince, clock)}` : status === "queued" ? ", waiting its turn" : ""}
        </span>
      ) : briefAt ? (
        <span className="v-status-line">
          <i className="v-status-dot" aria-hidden />
          read {sinceText(briefAt, clock)}
        </span>
      ) : (
        <span className="v-status-line">no briefing yet</span>
      )}
      {briefAt && (
        <span className="v-status-meta tabular">
          based on {plural(reads, "read", "reads")}
          {dropped > 0 && `, ${plural(dropped, "sentence", "sentences")} dropped`}
        </span>
      )}
      {briefAt && newEvents > 0 && !busy && (
        <span className="v-status-meta" data-tone="time" title={`${plural(newEvents, "event", "events")} since this briefing`}>
          new activity since
        </span>
      )}
      {tracked && checkedAt && (
        <span className="v-status-meta" title="Orbit reads your repos for new commits every minute">
          commits checked {sinceText(checkedAt, clock)}
        </span>
      )}
      {failed && !busy && (
        <span className="v-status-meta" data-tone="time" title={reason}>
          Last refresh failed: {shortReason}
        </span>
      )}
      {error && (
        <span className="v-status-meta" data-tone="time" role="alert">
          {error}
        </span>
      )}
      <button
        type="button"
        className="ghost v-refresh"
        onClick={refresh}
        disabled={busy || pending || !tracked}
        title={tracked ? "Prepare a fresh briefing now" : "Track this venture on the Ventures page to prepare briefings"}
      >
        {pending ? "Asking" : "Refresh"}
      </button>
    </div>
  )
}
