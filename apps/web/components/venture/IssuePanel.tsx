"use client"

import { usePathname, useRouter } from "next/navigation"
import { useCallback, useEffect, useRef, type ReactNode } from "react"

type Router = ReturnType<typeof useRouter>

/**
 * The issue this tab pushed onto history, so closing can step Back to the page it
 * came from. A panel reached by a link was not pushed here: closing replaces the URL
 * instead of stepping out of Orbit.
 */
let pushed: string | null = null

/** Open an issue's panel by adding `?issue=` to the URL, so Back closes it. */
export function openIssue(router: Router, issueId: string, section?: "dig" | "fix"): void {
  pushed = issueId
  router.push(`?issue=${encodeURIComponent(issueId)}${section ? `#${section}` : ""}`, { scroll: false })
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select, textarea, summary, [tabindex]:not([tabindex="-1"])'

/**
 * The slide-in panel for one waiting item: a dialog over the dimmed page, about
 * 560px wide, full width on a phone. Focus moves to its heading on open (or to the
 * section the URL names) and back to the row on close; Escape, the close control,
 * the dimmed page and the browser's Back all close it. Tab stays inside it.
 */
export default function IssuePanel({ issueId, labelId, children }: { issueId: string; labelId: string; children: ReactNode }) {
  const router = useRouter()
  const pathname = usePathname()
  const ref = useRef<HTMLElement>(null)

  const close = useCallback(() => {
    if (pushed === issueId) {
      pushed = null
      router.back()
    } else {
      router.replace(pathname, { scroll: false })
    }
  }, [issueId, pathname, router])

  useEffect(() => {
    const panel = ref.current
    if (!panel) return
    const heading = document.getElementById(labelId)
    heading?.focus({ preventScroll: true })
    const section = window.location.hash.slice(1)
    if (section === "dig" || section === "fix") panel.querySelector(`#issue-${section}`)?.scrollIntoView({ block: "start" })
    return () => {
      // Back to the row it came from, when that row is still on the page.
      document.querySelector<HTMLElement>(`[data-issue-open="${CSS.escape(issueId)}"]`)?.focus({ preventScroll: true })
    }
  }, [issueId, labelId])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // A pinned source popover closes first; its own handler sees the same key.
        if (document.querySelector(".ip [data-open]")) return
        e.preventDefault()
        close()
        return
      }
      if (e.key !== "Tab" || !ref.current) return
      const items = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null)
      const first = items[0]
      const last = items[items.length - 1]
      if (!first || !last) return
      if (e.shiftKey && (document.activeElement === first || !ref.current.contains(document.activeElement))) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [close])

  return (
    <>
      <div className="ip-dim" aria-hidden onClick={close} />
      <aside className="ip" role="dialog" aria-modal="true" aria-labelledby={labelId} ref={ref}>
        <button type="button" className="ghost ip-close" onClick={close}>
          Close
        </button>
        {children}
      </aside>
    </>
  )
}
