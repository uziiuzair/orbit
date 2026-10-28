"use server"

import { revalidatePath } from "next/cache"
import { loadVentures, type VentureConfig } from "@orbit/attribute"
import { DIG_PREFIX } from "@orbit/agent/queue"
import { startFixFor, type OpenTarget } from "@orbit/agent/fix"
import { getIssue, open } from "@orbit/db"
import { briefingQueue } from "../../../lib/briefing-queue"
import { venturesError } from "../../../lib/roster"

/**
 * The founder asking for a fresh briefing. The id is checked against ventures.yml (and a
 * hand edit that broke the file is refused, not guessed around); the run itself happens
 * in the queue, one at a time, and the page shows its status.
 */
export async function refreshBriefing(id: string): Promise<void> {
  const venture = knownVenture(id)
  if (!venture.track) throw new Error(`${venture.name} is not tracked; turn it on in Ventures first`)
  briefingQueue().enqueue(id, "manual")
  revalidatePath(`/v/${id}`)
}

export async function queueStatus(id: string): Promise<"idle" | "queued" | "running"> {
  return briefingQueue().status(id)
}

/** The venture as ventures.yml has it now; a hand edit that broke the file is refused, not guessed around. */
function knownVenture(id: string): VentureConfig {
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
    if (!issue || issue.venture_id !== ventureId) throw new Error("That issue is no longer known to Orbit. Refresh the page.")
  } finally {
    db.close()
  }
}

/** Dig into one issue: queued behind any running briefing, one agent at a time. */
export async function startDig(ventureId: string, issueId: string): Promise<void> {
  checkIssue(ventureId, issueId)
  briefingQueue().dig(issueId)
  revalidatePath(`/v/${ventureId}`)
}

export async function digStatus(issueId: string): Promise<"idle" | "queued" | "running"> {
  return briefingQueue().status(`${DIG_PREFIX}${issueId}`)
}

/** Write the hand-off brief and open the Fix session; the result says where it opened. */
export async function startFix(
  ventureId: string,
  issueId: string,
  repoPath?: string,
): Promise<{ handoffId: string; target: OpenTarget; command: string; hint: string | null; worktree: string | null }> {
  checkIssue(ventureId, issueId)
  const result = await startFixFor(issueId, repoPath === undefined ? {} : { repoPath })
  revalidatePath(`/v/${ventureId}`)
  return result
}
