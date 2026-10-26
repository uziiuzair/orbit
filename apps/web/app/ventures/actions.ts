"use server"

import { revalidatePath } from "next/cache"
import { addVenture, editVentures, loadVentures, moveFolder, setTracked, splitFolder, unclaimedRepos, type VentureConfig } from "@orbit/attribute"
import { open } from "@orbit/db"
import { loadConfig } from "@orbit/daemon/config"
import { reattributeVenture } from "@orbit/daemon/pipeline"
import { collectNow } from "../../lib/live"
import { venturesError } from "../../lib/roster"

/**
 * The founder choosing what the orbit tracks. Each action edits ventures.yml
 * and, when something starts being tracked, runs collect and attribute so it
 * appears with its history straight away rather than on the next live tick.
 * Inputs are checked against ventures.yml and the folders on disk; nothing
 * the client sends is written unvalidated.
 */

/** ventures.yml as it stands, refusing to go on if the founder's hand edit broke it. */
function ventures(): VentureConfig[] {
  try {
    return loadVentures()
  } catch (e) {
    throw new Error(venturesError(e))
  }
}

function refresh(): void {
  revalidatePath("/", "layout")
}

export async function setTrack(id: string, track: boolean): Promise<void> {
  if (!ventures().some((v) => v.id === id)) throw new Error(`unknown venture ${id}`)
  editVentures((text) => setTracked(text, id, track))
  if (track) await collectNow()
  refresh()
}

export async function trackRepo(folder: string): Promise<void> {
  const root = loadConfig().ooozzyRoot
  if (!unclaimedRepos(root, ventures()).includes(folder)) throw new Error(`${folder} is not an untracked repo`)
  const id = folder.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "")
  const base = root.replace(/\/+$/, "")
  editVentures((text) => addVenture(text, id, [`${base}/${folder}`]))
  await collectNow()
  refresh()
}

/** Past decisions follow the new folders; the ladder supersedes, so nothing is lost. */
function reattribute(): void {
  const db = open()
  try {
    reattributeVenture(db, ventures())
  } finally {
    db.close()
  }
}

/** The folder must be one `from` really claims, which the edit itself checks against the file. */
export async function moveFolderAction(folder: string, from: string, to: string): Promise<void> {
  const known = ventures()
  if (!known.some((v) => v.id === from)) throw new Error(`unknown venture ${from}`)
  if (!known.some((v) => v.id === to)) throw new Error(`unknown venture ${to}`)
  editVentures((text) => moveFolder(text, folder, from, to))
  await collectNow()
  reattribute()
  refresh()
}

export async function splitFolderAction(folder: string, from: string, newId: string): Promise<void> {
  const known = ventures()
  if (!known.some((v) => v.id === from)) throw new Error(`unknown venture ${from}`)
  if (known.some((v) => v.id === newId)) throw new Error(`venture ${newId} already exists`)
  editVentures((text) => splitFolder(text, folder, from, newId))
  await collectNow()
  reattribute()
  refresh()
}
