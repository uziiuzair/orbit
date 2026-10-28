"use server"

import { revalidatePath } from "next/cache"
import { DIG_PREFIX } from "@orbit/agent/queue"
import { briefingQueue } from "../../../lib/briefing-queue"
import { actionFailure, digIssue, fixIssue, knownVenture, type ActionFailure, type FixStarted } from "../../../lib/issue-actions"

/**
 * The founder asking for a fresh briefing. The id is checked against ventures.yml (and a
 * hand edit that broke the file is refused, not guessed around); the run itself happens
 * in the queue, one at a time, and the page shows its status.
 */
export async function refreshBriefing(id: string): Promise<{ ok: true } | ActionFailure> {
  try {
    const venture = knownVenture(id)
    if (!venture.track) throw new Error(`${venture.name} is not tracked; turn it on in Ventures first`)
    briefingQueue().enqueue(id, "manual")
  } catch (e) {
    // Returned, not thrown: a production build hides a thrown action's message.
    return actionFailure(e)
  }
  revalidatePath(`/v/${id}`)
  return { ok: true }
}

export async function queueStatus(id: string): Promise<"idle" | "queued" | "running"> {
  return briefingQueue().status(id)
}

/**
 * Dig into one issue: queued behind any running briefing, one agent at a time. A refusal
 * is returned, not thrown, so its words reach the panel in a production build.
 */
export async function startDig(ventureId: string, issueId: string): Promise<{ ok: true } | ActionFailure> {
  const r = digIssue(ventureId, issueId, briefingQueue())
  if (r.ok) revalidatePath(`/v/${ventureId}`)
  return r
}

export async function digStatus(issueId: string): Promise<"idle" | "queued" | "running"> {
  return briefingQueue().status(`${DIG_PREFIX}${issueId}`)
}

/** Write the hand-off brief and open the Fix session; the result says where it opened, or why it did not. */
export async function startFix(ventureId: string, issueId: string, repoPath?: string): Promise<({ ok: true } & FixStarted) | ActionFailure> {
  const r = await fixIssue(ventureId, issueId, repoPath)
  if (r.ok) revalidatePath(`/v/${ventureId}`)
  return r
}
