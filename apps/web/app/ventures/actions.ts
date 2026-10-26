"use server"

import { revalidatePath } from "next/cache"
import { addVenture, editVentures, loadVentures, setTracked, unclaimedRepos } from "@orbit/attribute"
import { loadConfig } from "@orbit/daemon/config"
import { collectNow } from "../../lib/live"

/**
 * The founder choosing what the orbit tracks. Each action edits ventures.yml
 * and, when something starts being tracked, runs collect and attribute so it
 * appears with its history straight away rather than on the next live tick.
 * Inputs are checked against ventures.yml and the folders on disk; nothing
 * the client sends is written unvalidated.
 */

function refresh(): void {
  revalidatePath("/", "layout")
}

export async function setTrack(id: string, track: boolean): Promise<void> {
  if (!loadVentures().some((v) => v.id === id)) throw new Error(`unknown venture ${id}`)
  editVentures((text) => setTracked(text, id, track))
  if (track) collectNow()
  refresh()
}

export async function trackRepo(folder: string): Promise<void> {
  const root = loadConfig().ooozzyRoot
  if (!unclaimedRepos(root, loadVentures()).includes(folder)) throw new Error(`${folder} is not an untracked repo`)
  const id = folder.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "")
  const base = root.replace(/\/+$/, "")
  editVentures((text) => addVenture(text, id, [`${base}/${folder}`]))
  collectNow()
  refresh()
}
