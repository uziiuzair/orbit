"use server"

import { revalidatePath } from "next/cache"
import { loadVentures, type VentureConfig } from "@orbit/attribute"
import { briefingQueue } from "../../../lib/briefing-queue"
import { venturesError } from "../../../lib/roster"

/**
 * The founder asking for a fresh briefing. The id is checked against ventures.yml (and a
 * hand edit that broke the file is refused, not guessed around); the run itself happens
 * in the queue, one at a time, and the page shows its status.
 */
export async function refreshBriefing(id: string): Promise<void> {
  let known: VentureConfig[]
  try {
    known = loadVentures()
  } catch (e) {
    throw new Error(venturesError(e))
  }
  const venture = known.find((v) => v.id === id)
  if (!venture) throw new Error(`unknown venture ${id}`)
  if (!venture.track) throw new Error(`${venture.name} is not tracked; turn it on in Ventures first`)
  briefingQueue().enqueue(id, "manual")
  revalidatePath(`/v/${id}`)
}

export async function queueStatus(id: string): Promise<"idle" | "queued" | "running"> {
  return briefingQueue().status(id)
}
