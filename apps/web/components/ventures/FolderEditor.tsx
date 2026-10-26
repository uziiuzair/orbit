"use client"

import { useState } from "react"

/**
 * Inline editor under a venture's row: each folder can move to another venture
 * or be split out into one of its own. The server checks both against
 * ventures.yml; the select and the slug field only make the common case quick.
 */
export default function FolderEditor({
  id,
  folders,
  others,
  disabled,
  onMove,
  onSplit,
}: {
  id: string
  folders: string[]
  others: { id: string; name: string }[]
  disabled: boolean
  onMove: (folder: string, to: string) => void
  onSplit: (folder: string, newId: string) => void
}) {
  const [splitting, setSplitting] = useState<string | null>(null)
  const [slug, setSlug] = useState("")
  const valid = /^[a-z0-9][a-z0-9-]*$/.test(slug) && !others.some((o) => o.id === slug) && slug !== id

  return (
    <ul className="r-folders" aria-label="Folders">
      {folders.map((f) => (
        <li key={f} className="r-folder">
          <code>{f}</code>
          {splitting === f ? (
            <form
              className="r-folder-act"
              onSubmit={(e) => {
                e.preventDefault()
                if (valid) onSplit(f, slug)
              }}
            >
              <input
                className="r-input"
                value={slug}
                onChange={(e) => setSlug(e.target.value.toLowerCase())}
                placeholder="new-venture-id"
                aria-label={`Id for the venture split from ${f}`}
                autoFocus
              />
              <button type="submit" className="ghost" disabled={disabled || !valid}>
                Split out
              </button>
              <button type="button" className="ghost" onClick={() => setSplitting(null)}>
                Cancel
              </button>
            </form>
          ) : (
            <div className="r-folder-act">
              <select
                className="r-input"
                value=""
                disabled={disabled || others.length === 0}
                aria-label={`Move ${f} to another venture`}
                onChange={(e) => e.target.value && onMove(f, e.target.value)}
              >
                <option value="">Move to...</option>
                {others.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="ghost"
                disabled={disabled}
                onClick={() => {
                  setSlug("")
                  setSplitting(f)
                }}
              >
                Split out
              </button>
            </div>
          )}
        </li>
      ))}
    </ul>
  )
}
