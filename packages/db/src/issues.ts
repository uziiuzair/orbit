import { ulid } from "ulid"
import { writeTx, type DB } from "./open.ts"
import { rfc3339 } from "./paths.ts"

export interface IssueInput {
  /** Facts: "facts:<ventureId>:<WaitingItem.key>". Agent: an existing issue id, or null for new. */
  id: string | null
  origin: "facts" | "agent"
  kind: string
  title: string
  context: string
  repo: string | null
  sources: unknown[] // stored as JSON as given
}

export interface IssueRow {
  id: string
  venture_id: string
  origin: "facts" | "agent"
  kind: string
  title: string
  repo: string | null
  first_seen: string
  last_seen: string
  resolved_at: string | null
}

export interface SightingRow {
  issue_id: string
  seen_at: string
  source: string
  title: string
  context: string
  sources: string
}

export interface DigRow {
  id: string
  issue_id: string
  run_id: string
  created_at: string
  valid_json: string
  report: string
}

export interface HandoffRow {
  id: string
  issue_id: string
  created_at: string
  target: "conduit" | "terminal" | "copy"
  repo_path: string
  worktree: string | null
  brief_path: string
}

const DEFAULT_OPEN_LIMIT = 20

/**
 * Record what a facts read or a briefing showed, in one transaction.
 * facts null: leave facts issues alone. agent null: not a briefing, leave agent issues alone.
 * A non-null list resolves that origin's open issues that are absent from it.
 * Returns the issue id for each input, in order (new agent issues get a fresh ULID).
 * Everything is scoped to ventureId: an agent id that belongs to another venture
 * or to a facts issue is treated as unknown. Facts ids are `facts:<ventureId>:<key>`;
 * a facts input whose id is owned by another venture is skipped (no writes, its id is
 * still returned), and a facts input with a null id is skipped (returns "" at its position).
 * Facts sightings use source "facts";
 * agent sightings use the call's source (e.g. "brief:<run id>").
 */
export function recordIssues(
  db: DB,
  input: { ventureId: string; now: Date; source: string; facts: IssueInput[] | null; agent: IssueInput[] | null }
): { facts: string[]; agent: string[] } {
  const { ventureId, now } = input
  const at = rfc3339(now)

  const find = db.prepare("SELECT * FROM issue WHERE id = ? AND venture_id = ? AND origin = ?")
  const byId = db.prepare("SELECT venture_id FROM issue WHERE id = ?")
  const insert = db.prepare(
    "INSERT INTO issue (id, venture_id, origin, kind, title, repo, first_seen, last_seen, resolved_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)"
  )
  const update = db.prepare(
    "UPDATE issue SET kind = ?, title = ?, repo = ?, last_seen = ?, resolved_at = NULL WHERE id = ?"
  )
  const latest = db.prepare("SELECT title, context FROM issue_sighting WHERE issue_id = ? ORDER BY seen_at DESC LIMIT 1")
  const sight = db.prepare(
    "INSERT OR REPLACE INTO issue_sighting (issue_id, seen_at, source, title, context, sources) VALUES (?, ?, ?, ?, ?, ?)"
  )
  const resolveMissing = (origin: "facts" | "agent", keep: string[]) => {
    const open = db
      .prepare("SELECT id FROM issue WHERE venture_id = ? AND origin = ? AND resolved_at IS NULL")
      .pluck()
      .all(ventureId, origin) as string[]
    const keepSet = new Set(keep)
    const close = db.prepare("UPDATE issue SET resolved_at = ? WHERE id = ?")
    for (const id of open) if (!keepSet.has(id)) close.run(at, id)
  }

  const record = (list: IssueInput[], origin: "facts" | "agent", source: string): string[] => {
    const done = new Map<string, string>() // input id -> resolved id, so duplicates share one
    return list.map((i) => {
      if (i.id !== null && done.has(i.id)) return done.get(i.id)!
      let id: string
      if (origin === "facts") {
        if (i.id === null) return "" // no id to track: skipped
        const owner = byId.get(i.id) as { venture_id: string } | undefined
        if (owner && owner.venture_id !== ventureId) return i.id // owned by another venture: skipped
        id = i.id
      } else {
        id = i.id !== null && find.get(i.id, ventureId, "agent") ? i.id : ulid()
      }
      const existing = find.get(id, ventureId, origin) as IssueRow | undefined
      let write: boolean
      if (!existing) {
        insert.run(id, ventureId, origin, i.kind, i.title, i.repo, at, at)
        write = true
      } else {
        const prev = latest.get(id) as { title: string; context: string } | undefined
        write = existing.resolved_at !== null || !prev || prev.title !== i.title || prev.context !== i.context
        update.run(i.kind, i.title, i.repo, at, id)
      }
      if (write) sight.run(id, at, source, i.title, i.context, JSON.stringify(i.sources))
      if (i.id !== null) done.set(i.id, id)
      return id
    })
  }

  return writeTx(db, () => {
    const facts = input.facts ? record(input.facts, "facts", "facts") : []
    const agent = input.agent ? record(input.agent, "agent", input.source) : []
    if (input.facts) resolveMissing("facts", facts)
    if (input.agent) resolveMissing("agent", agent)
    return { facts, agent }
  })
}

export function openAgentIssues(db: DB, ventureId: string, limit: number = DEFAULT_OPEN_LIMIT): IssueRow[] {
  return db
    .prepare(
      "SELECT * FROM issue WHERE venture_id = ? AND origin = 'agent' AND resolved_at IS NULL ORDER BY last_seen DESC, id DESC LIMIT ?"
    )
    .all(ventureId, limit) as IssueRow[]
}

export function getIssue(db: DB, id: string): IssueRow | null {
  return (db.prepare("SELECT * FROM issue WHERE id = ?").get(id) as IssueRow | undefined) ?? null
}

export function issueSightings(db: DB, id: string): SightingRow[] {
  return db.prepare("SELECT * FROM issue_sighting WHERE issue_id = ? ORDER BY seen_at DESC").all(id) as SightingRow[]
}

export function saveDig(db: DB, row: Omit<DigRow, "id">): string {
  const id = ulid()
  db.prepare("INSERT INTO dig (id, issue_id, run_id, created_at, valid_json, report) VALUES (?, ?, ?, ?, ?, ?)").run(
    id,
    row.issue_id,
    row.run_id,
    row.created_at,
    row.valid_json,
    row.report
  )
  return id
}

export function issueDigs(db: DB, id: string): DigRow[] {
  return db.prepare("SELECT * FROM dig WHERE issue_id = ? ORDER BY created_at DESC, id DESC").all(id) as DigRow[]
}

/** `row.id` lets the caller name the brief file and worktree slug before the row exists. */
export function saveHandoff(db: DB, row: Omit<HandoffRow, "id"> & { id?: string }): string {
  const id = row.id ?? ulid()
  db.prepare(
    "INSERT INTO handoff (id, issue_id, created_at, target, repo_path, worktree, brief_path) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).run(id, row.issue_id, row.created_at, row.target, row.repo_path, row.worktree, row.brief_path)
  return id
}

/** A fresh ULID, for a row id chosen before the row is written. */
export function newRowId(): string {
  return ulid()
}

export function issueHandoffs(db: DB, id: string): HandoffRow[] {
  return db.prepare("SELECT * FROM handoff WHERE issue_id = ? ORDER BY created_at DESC, id DESC").all(id) as HandoffRow[]
}
