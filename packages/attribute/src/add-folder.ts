import { realpathSync, statSync } from "node:fs"
import { basename, isAbsolute, resolve } from "node:path"
import { parseDocument } from "yaml"
import { expandHome } from "@orbit/db"
import { addVenture, VENTURES_WRITE } from "./edit.ts"
import { globMatcher, parseVentures } from "./ventures.ts"

/**
 * Adding a project from anywhere on disk (`orbit add`, the Ventures page's
 * "Add a folder"). The folder is stored as one absolute path whatever way the
 * founder typed it, so the same folder can never be listed twice.
 */

/** A venture id from the folder's name: lowercase ASCII letters, digits and hyphens. Empty when nothing is left. */
export function folderSlug(folder: string): string {
  return basename(folder)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

/**
 * `~/x/`, a relative path, a path with spaces or a symlink, as the one absolute
 * real path ventures.yml stores. The folder must exist and be a directory.
 */
export function resolveFolder(input: string, cwd: string = process.cwd()): string {
  const typed = input.trim()
  if (!typed) throw new Error("give a folder path")
  const abs = resolve(cwd, expandHome(typed))
  let real: string
  try {
    real = realpathSync(abs)
  } catch {
    throw new Error(`no folder at ${abs}`)
  }
  if (!statSync(real).isDirectory()) throw new Error(`${abs} is not a folder`)
  return real
}

/** A literal entry as its real path, so an entry written through a symlink still claims its folder. Null for a glob or a missing path. */
function realEntry(entry: string): string | null {
  if (entry.includes("*")) return null
  try {
    return realpathSync(expandHome(entry))
  } catch {
    return null
  }
}

function covers(claimed: string | null, folder: string): boolean {
  return claimed !== null && (folder === claimed || folder.startsWith(claimed.replace(/\/+$/, "") + "/"))
}

/**
 * ventures.yml with `folder` added: to `opts.venture` when given, else as a new
 * venture slugged from the folder name (named `opts.name`, else from the slug).
 * A folder any venture already covers, literally or through a glob, is refused.
 */
export function addFolder(text: string, folder: string, opts: { venture?: string; name?: string }): string {
  if (!isAbsolute(folder)) throw new Error(`${folder} is not an absolute path`)
  const ventures = parseVentures(text)
  const owner = ventures.find((v) => v.folders.some((g) => globMatcher(g)(folder) || covers(realEntry(g), folder)))
  if (owner) throw new Error(`folder already belongs to ${owner.id}`)

  if (opts.venture === undefined) {
    const id = folderSlug(folder)
    if (!id) throw new Error(`no venture id can be made from "${basename(folder)}"; pass --venture or rename the folder`)
    if (ventures.some((v) => v.id === id)) throw new Error(`venture ${id} already exists`)
    return addVenture(text, id, [folder], opts.name?.trim() || undefined)
  }

  if (!ventures.some((v) => v.id === opts.venture)) throw new Error(`unknown venture ${opts.venture}`)
  const doc = parseDocument(text)
  const path = ["ventures", opts.venture, "folders"]
  if (doc.hasIn(path)) doc.addIn(path, folder)
  else doc.setIn(path, doc.createNode([folder]))
  const out = doc.toString(VENTURES_WRITE)
  parseVentures(out)
  return out
}
