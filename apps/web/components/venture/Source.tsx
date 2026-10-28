"use client"

import { useEffect, useId, useRef, useState } from "react"
import type { SourceRef } from "../../lib/venture-view"

/**
 * The small mono marker that ends a sentence and says where it came from.
 * Hovering or focusing it shows the cited sources; a click pins them open so
 * a quote can be read or a link followed. Links are only ever built by code,
 * and every word here is a React text node: a quote holding a URL stays text.
 * A source whose quote the validator could not find says so.
 */

const MAX_MARKS = 2

/** The marker's words: each distinct short label, the first two, then a count. */
function markText(sources: SourceRef[]): string {
  const marks = [...new Set(sources.map((s) => s.mark ?? s.label))]
  const shown = marks.slice(0, MAX_MARKS).join(" · ")
  return marks.length > MAX_MARKS ? `${shown} +${marks.length - MAX_MARKS}` : shown
}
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
        {markText(sources)}
      </button>
      <span className="v-src-pop" id={id} role="note">
        <span className="v-src-head">Sources</span>
        {sources.map((s, i) => (
          <span key={i} className="v-src-item">
            <span className="v-src-line">
              {s.href ? (
                <a href={s.href} target="_blank" rel="noreferrer">
                  {s.label}
                </a>
              ) : (
                <span className="v-src-label">{s.label}</span>
              )}
              {s.verified === false && <span className="v-src-unverified">not verified</span>}
            </span>
            {s.quote && <q>{s.quote}</q>}
          </span>
        ))}
      </span>
    </span>
  )
}

/**
 * Where a block of prose came from, set under it rather than between its sentences, so
 * the copy reads as copy. Identical sources are listed once, and sources sharing a short
 * label share one marker.
 */
export function SourceList({ sources }: { sources: SourceRef[] }) {
  const groups = new Map<string, SourceRef[]>()
  const seen = new Set<string>()
  for (const s of sources) {
    const key = `${s.label}\u0000${s.quote ?? ""}`
    if (seen.has(key)) continue
    seen.add(key)
    const mark = s.mark ?? s.label
    groups.set(mark, [...(groups.get(mark) ?? []), s])
  }
  if (groups.size === 0) return null
  return (
    <div className="v-src-list">
      <span className="v-src-list-head">Sources</span>
      {[...groups.entries()].map(([mark, refs]) => (
        <Source key={mark} sources={refs} />
      ))}
    </div>
  )
}
