"use client"

import Link from "next/link"
import { type FormEvent, useState, useTransition } from "react"
import { addFolderAction, moveFolderAction, renameAction, setTrack, splitFolderAction, trackRepo } from "../../app/ventures/actions"
import type { RosterRow } from "../../lib/data"
import { folderLabel } from "../../lib/roster.ts"
import FolderEditor from "./FolderEditor"
import OrbitMark from "./OrbitMark"
import Ribbon from "./Ribbon"

/**
 * One row per venture: where it sits on the orbit, its folders, six months of
 * activity, a status line and the tracking switch. Untracked ventures keep
 * their row, dimmed, so turning one back on is the same switch. Turning one
 * on, or adding a repo, runs a collect, which takes a few seconds, so the row
 * says so while it works. Any folder on disk can be added by its path; the
 * repos under the projects root that no venture claims are listed only when a
 * root is set.
 */
export default function Roster({
  rows,
  unclaimed,
  root,
  now,
}: {
  rows: RosterRow[]
  unclaimed: string[]
  root: string | null
  now: string
}) {
  const [pending, startTransition] = useTransition()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)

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
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      <ul className="r-roster">
        {rows.map((r) => {
          const working = busy === r.id
          const silent = r.days_since === null || r.ring === "drifting"
          const status = working ? (r.track ? "leaving the orbit" : "collecting") : r.status
          return (
            <li key={r.id} className="r-row" data-off={!r.track || undefined}>
              <OrbitMark id={r.id} ring={r.ring} drift={r.drift} quiet={r.quiet} track={r.track} silent={silent} />
              <div className="r-name">
                {renaming === r.id ? (
                  <NameField
                    initial={r.name}
                    onDone={(name) => {
                      setRenaming(null)
                      if (name !== null && name !== r.name) run(r.id, () => renameAction(r.id, name))
                    }}
                  />
                ) : (
                  <span className="r-name-line">
                    <Link href={`/v/${r.id}`}>{r.name}</Link>
                    <button
                      type="button"
                      className="r-rename"
                      aria-label={`Rename ${r.name}`}
                      disabled={pending}
                      onClick={() => setRenaming(r.id)}
                    >
                      Rename
                    </button>
                  </span>
                )}
                <button
                  type="button"
                  className="r-folders-toggle"
                  aria-expanded={editing === r.id}
                  title={r.folders.join("\n")}
                  onClick={() => setEditing(editing === r.id ? null : r.id)}
                >
                  {folderLabel(r.folders)}
                </button>
              </div>
              <Ribbon counts={r.ribbon} levels={r.levels} now={now} />
              <Status text={status} tone={working ? "time" : r.track && r.quiet ? "time" : undefined} />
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
              {editing === r.id && (
                <FolderEditor
                  id={r.id}
                  folders={r.folders}
                  others={rows.filter((o) => o.id !== r.id).map((o) => ({ id: o.id, name: o.name }))}
                  disabled={pending}
                  onMove={(folder, to) => {
                    setEditing(null)
                    run(r.id, () => moveFolderAction(folder, r.id, to))
                  }}
                  onSplit={(folder, newId) => {
                    setEditing(null)
                    run(r.id, () => splitFolderAction(folder, r.id, newId))
                  }}
                />
              )}
            </li>
          )
        })}
      </ul>

      <AddFolder disabled={pending} />

      {root !== null && unclaimed.length > 0 && (
        <section className="r-unclaimed" aria-labelledby="r-unclaimed-label">
          <h2 className="r-label" id="r-unclaimed-label">
            Not in your orbit yet <span className="r-label-count">{unclaimed.length}</span>
            <span className="r-label-note">Git repos in {root} that no venture claims</span>
          </h2>
          <ul className="r-roster">
            {unclaimed.map((f) => (
              <li key={f} className="r-row" data-off data-unclaimed>
                <OrbitMark id={f} ring="drifting" drift={1} quiet={false} track={false} silent />
                <div className="r-name">
                  <span>{f}</span>
                  <small>
                    {root.replace(/\/+$/, "")}/{f}
                  </small>
                </div>
                <span className="r-unclaimed-note">Adding it makes a venture of its own, with its history.</span>
                <Status text={busy === f ? "collecting" : "untracked repo"} tone={busy === f ? "time" : undefined} />
                <button type="button" className="ghost r-add" disabled={pending} onClick={() => run(f, () => trackRepo(f))}>
                  Add
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}

/** What waits on the founder is set in the time accent; the rest reads quietly. */
function Status({ text, tone }: { text: string; tone?: "time" }) {
  const parts = text.split(" · ")
  return (
    <span className="r-status" data-tone={tone}>
      {parts.map((p, i) => (
        <span key={i}>
          {i > 0 && " · "}
          {p.endsWith(" waiting") ? <b>{p}</b> : p}
        </span>
      ))}
    </span>
  )
}

/** The name, editable in place: Enter or leaving the field saves, Escape keeps the old one. */
function NameField({ initial, onDone }: { initial: string; onDone: (name: string | null) => void }) {
  const [value, setValue] = useState(initial)
  const save = () => onDone(value.trim() ? value : null)
  return (
    <input
      className="r-name-input"
      aria-label="Venture name"
      value={value}
      maxLength={60}
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setValue(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur()
        if (e.key === "Escape") onDone(null)
      }}
    />
  )
}

/**
 * Any folder, typed as a path, joins the orbit as a venture of its own. The
 * server resolves `~`, a trailing slash and symlinks, and says why it refused
 * right under the field.
 */
function AddFolder({ disabled }: { disabled: boolean }) {
  const [path, setPath] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [adding, startAdding] = useTransition()
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!path.trim()) return
    setError(null)
    startAdding(async () => {
      const r = await addFolderAction(path.trim())
      if (r.ok) setPath("")
      else setError(r.error)
    })
  }
  return (
    <form className="r-addfolder" onSubmit={submit}>
      <label className="r-addfolder-label" htmlFor="r-addfolder-path">
        Add a folder
      </label>
      <input
        id="r-addfolder-path"
        className="r-addfolder-input"
        placeholder="/path/to/project"
        value={path}
        spellCheck={false}
        autoComplete="off"
        aria-invalid={error !== null || undefined}
        aria-describedby={error ? "r-addfolder-error" : undefined}
        onChange={(e) => setPath(e.target.value)}
      />
      <span className="r-status" data-tone={adding ? "time" : undefined}>
        {adding ? "collecting" : ""}
      </span>
      <button type="submit" className="ghost r-add" disabled={disabled || adding || !path.trim()}>
        Add
      </button>
      {error && (
        <p className="r-addfolder-error" id="r-addfolder-error" role="alert">
          {error}
        </p>
      )}
    </form>
  )
}
