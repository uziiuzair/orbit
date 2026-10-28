import { loadVentures, type VentureConfig } from "@orbit/attribute"
import { IssueRefusal, startFixFor, UNKNOWN_ISSUE, type FixDeps, type OpenTarget } from "@orbit/agent/fix"
import { getIssue, open } from "@orbit/db"
import { venturesError } from "./roster.ts"

/**
 * What the panel's Dig and Fix server actions do, as plain functions so they can be
 * tested without Next. They return their failures instead of throwing: a production
 * build replaces a thrown server-action message with a generic one, and the panel
 * needs both the founder-readable text and a code to act on.
 */

export type ActionCode = "pick-folder" | "unknown-issue" | "error"
export type ActionFailure = { ok: false; code: ActionCode; error: string }

export interface FixStarted {
  handoffId: string
  target: OpenTarget
  command: string
  hint: string | null
  worktree: string | null
}

export function actionFailure(e: unknown): ActionFailure {
  if (e instanceof IssueRefusal) return { ok: false, code: e.code, error: e.message }
  return { ok: false, code: "error", error: e instanceof Error ? e.message : String(e) }
}

/** The venture as ventures.yml has it now; a hand edit that broke the file is refused, not guessed around. */
export function knownVenture(id: string): VentureConfig {
  let known: VentureConfig[]
  try {
    known = loadVentures()
  } catch (e) {
    throw new Error(venturesError(e))
  }
  const venture = known.find((v) => v.id === id)
  if (!venture) throw new Error(`unknown venture ${id}`)
  return venture
}

/** The issue must still exist and belong to this venture. */
function checkIssue(ventureId: string, issueId: string): void {
  knownVenture(ventureId)
  const db = open()
  try {
    const issue = getIssue(db, issueId)
    if (!issue || issue.venture_id !== ventureId) throw new IssueRefusal("unknown-issue", UNKNOWN_ISSUE)
  } finally {
    db.close()
  }
}

/** Queue a Dig into one issue; `queue` is the server's one queue. */
export function digIssue(ventureId: string, issueId: string, queue: { dig(issueId: string): void }): { ok: true } | ActionFailure {
  try {
    checkIssue(ventureId, issueId)
    queue.dig(issueId)
    return { ok: true }
  } catch (e) {
    return actionFailure(e)
  }
}

/** Write the hand-off brief and open the Fix session; the result says where it opened. */
export async function fixIssue(
  ventureId: string,
  issueId: string,
  repoPath?: string,
  deps: FixDeps = {},
): Promise<({ ok: true } & FixStarted) | ActionFailure> {
  try {
    checkIssue(ventureId, issueId)
    const r = await startFixFor(issueId, repoPath === undefined ? {} : { repoPath }, deps)
    return { ok: true, ...r }
  } catch (e) {
    return actionFailure(e)
  }
}
