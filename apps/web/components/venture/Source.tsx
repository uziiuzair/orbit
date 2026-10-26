"use client"

import { useEffect, useId, useRef, useState } from "react"
import type { SourceRef } from "../../lib/venture-view"

/**
 * The small mono marker that ends a sentence and says where it came from.
 * Hovering or focusing it shows the cited sources; a click pins them open so
 * a quote can be read or a link followed. Links are only ever built by code.
 */
export default function Source({ sources }: { sources: SourceRef[] }) {
  const [pinned, setPinned] = useState(false)
  const ref = useRef<HTMLSpanElement>(null)
  const id = useId()

  useEffect(() => {
    if (!pinned) return
    const away = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setPinned(false)
    }
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPinned(false)
    }
    document.addEventListener("pointerdown", away)
    document.addEventListener("keydown", esc)
    return () => {
      document.removeEventListener("pointerdown", away)
      document.removeEventListener("keydown", esc)
    }
  }, [pinned])

  if (sources.length === 0) return null
  return (
    <span className="v-src" ref={ref} data-open={pinned || undefined}>
      <button type="button" className="v-src-mark" aria-expanded={pinned} aria-controls={id} onClick={() => setPinned((p) => !p)}>
        {sources.map((s) => s.label).join(" · ")}
      </button>
      <span className="v-src-pop" id={id} role="note">
        <span className="v-src-head">Sources</span>
        {sources.map((s, i) => (
          <span key={i} className="v-src-item">
            {s.href ? (
              <a href={s.href} target="_blank" rel="noreferrer">
                {s.label}
              </a>
            ) : (
              <span className="v-src-label">{s.label}</span>
            )}
            {s.quote && <q>{s.quote}</q>}
          </span>
        ))}
      </span>
    </span>
  )
}
