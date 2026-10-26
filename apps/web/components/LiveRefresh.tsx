"use client"

import { useRouter } from "next/navigation"
import { useEffect } from "react"

/**
 * Re-reads the server's data on an interval and when the window regains
 * focus, so an open page follows the ledger the server keeps current. A
 * refresh re-renders server components only; the orbit keeps its layout
 * unless the set of ventures changed.
 */
export default function LiveRefresh({ everyMs = 30_000 }: { everyMs?: number }) {
  const router = useRouter()
  useEffect(() => {
    const t = setInterval(() => router.refresh(), everyMs)
    const onFocus = () => router.refresh()
    window.addEventListener("focus", onFocus)
    return () => {
      clearInterval(t)
      window.removeEventListener("focus", onFocus)
    }
  }, [router, everyMs])
  return null
}
