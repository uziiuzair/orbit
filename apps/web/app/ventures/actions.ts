"use server"

import { revalidatePath } from "next/cache"
import {
  addFolder,
  addVenture,
  editVentures,
  loadVentures,
  moveFolder,
  renameVenture,
  resolveFolder,
  setGaProperties,
  setTracked,
  splitFolder,
  unclaimedRepos,
  type VentureConfig,
} from "@orbit/attribute"
import { mkdirSync, writeFileSync } from "node:fs"
import { isAbsolute, join } from "node:path"
import { propertyName } from "@orbit/collectors"
import { open, orbitHome, syncVentures } from "@orbit/db"
import { loadConfig, projectsRoot } from "@orbit/daemon/config"
import { reattributeVenture } from "@orbit/daemon/pipeline"
import { groupingKey, readDismissed, readGaProperties } from "../../lib/data"
import { collectNow } from "../../lib/live"
import { actionFailure, type ActionFailure } from "../../lib/issue-actions"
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

/**
 * Renames a venture in ventures.yml and in the database's copy, so every page shows the
 * new name at once instead of after the next live tick. Nothing else changes.
 */
export async function renameAction(id: string, name: string): Promise<void> {
  if (!ventures().some((v) => v.id === id)) throw new Error(`unknown venture ${id}`)
  editVentures((text) => renameVenture(text, id, name))
  const db = open()
  try {
    syncVentures(db, ventures())
  } finally {
    db.close()
  }
  refresh()
}

export async function trackRepo(folder: string): Promise<void> {
  const root = projectsRoot(loadConfig())
  if (root === null) throw new Error("no projects root is set")
  if (!unclaimedRepos(root, ventures()).includes(folder)) throw new Error(`${folder} is not an untracked repo`)
  const id = folder.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "")
  const base = root.replace(/\/+$/, "")
  editVentures((text) => addVenture(text, id, [`${base}/${folder}`]))
  await collectNow()
  refresh()
}

/**
 * "Add a folder": any folder on disk, typed as a path, becomes a venture of its
 * own or another folder of `venture`. The path is resolved to one absolute real
 * path before it is checked against ventures.yml, so the same folder cannot be
 * listed twice. Failures come back as values: a production build hides a thrown
 * message, and the founder needs to read why.
 */
export async function addFolderAction(path: string, venture?: string): Promise<{ ok: true } | ActionFailure> {
  try {
    if (typeof path !== "string" || path.length > 1024) throw new Error("not a folder path")
    // The server's working directory means nothing to the founder, so a relative path is refused.
    if (!isAbsolute(path.trim()) && !path.trim().startsWith("~")) throw new Error("give the full path, like /path/to/project")
    const folder = resolveFolder(path)
    ventures()
    editVentures((text) => addFolder(text, folder, venture ? { venture } : {}))
  } catch (e) {
    return actionFailure(e)
  }
  // The folder is in ventures.yml either way; a failed collect only means the live tick picks it up.
  try {
    await collectNow()
  } catch (e) {
    console.error("[orbit] collect after adding a folder failed:", (e as Error).message)
  }
  refresh()
  return { ok: true }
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

/**
 * Confirm which venture a Google Analytics property belongs to, or that it
 * belongs to none (`venture` null). A property counts for one venture only, so
 * it leaves any other that listed it. The property must be one the last GA
 * collect listed. Traffic follows on the next snapshot run, not here: this
 * page never calls Google.
 */
export async function confirmGaProperty(property: string, venture: string | null): Promise<void> {
  const known = ventures()
  if (venture !== null && !known.some((v) => v.id === venture)) throw new Error(`unknown venture ${venture}`)
  const id = propertyName(property)
  if (!(readGaProperties() ?? []).some((p) => propertyName(p.id) === id)) {
    throw new Error(`${property} is not a listed Google Analytics property`)
  }
  editVentures((text) => {
    let out = text
    for (const v of known) {
      const kept = v.ga_properties.filter((p) => propertyName(p) !== id)
      if (v.id === venture) out = setGaProperties(out, v.id, [...kept, id])
      else if (kept.length !== v.ga_properties.length) out = setGaProperties(out, v.id, kept)
    }
    return out
  })
  refresh()
}

/**
 * The founder turning down one of the agent's grouping suggestions. Kept in
 * ~/.orbit/dismissed.json so the same proposal does not come back with every
 * new brief; ventures.yml is not touched.
 */
export async function dismissGrouping(folder: string, venture: string): Promise<void> {
  if (!ventures().some((v) => v.id === venture)) throw new Error(`unknown venture ${venture}`)
  if (typeof folder !== "string" || !folder || folder.length > 1024) throw new Error("not a folder")
  const dismissed = readDismissed()
  dismissed.add(groupingKey(folder, venture))
  mkdirSync(orbitHome(), { recursive: true })
  writeFileSync(join(orbitHome(), "dismissed.json"), JSON.stringify({ grouping: [...dismissed].sort() }, null, 2) + "\n")
  refresh()
}
