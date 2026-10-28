import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { parseDocument, type Document } from "yaml"
import { expandHome } from "@orbit/db"
import { globMatcher, parseVentures, titleCase, venturesPath, type VentureConfig } from "./ventures.ts"

/**
 * Edits to ventures.yml made from the UI. They go through the yaml Document
 * API so the founder's comments and ordering survive, and every result is
 * re-parsed before it is written: a bad edit never reaches the file.
 */

/** Never fold a long line: a folder path with a space must stay on one line the founder can read and grep. */
export const VENTURES_WRITE = { lineWidth: 0 } as const

export function setTracked(text: string, id: string, track: boolean): string {
  const doc = parseDocument(text)
  if (!doc.hasIn(["ventures", id])) throw new Error(`no venture "${id}" in ventures.yml`)
  // `track: true` is the default, so turning a venture back on removes the
  // key rather than leaving noise in a file the founder reads.
  if (track) doc.deleteIn(["ventures", id, "track"])
  else doc.setIn(["ventures", id, "track"], false)
  const out = doc.toString(VENTURES_WRITE)
  parseVentures(out)
  return out
}

/**
 * The name the app shows. The id and folders stay as they are, so the ledger, briefings
 * and every rule keep pointing at the same venture whatever it is called.
 */
export function renameVenture(text: string, id: string, name: string): string {
  const clean = name.replace(/\s+/g, " ").trim()
  if (!clean) throw new Error("a venture needs a name")
  if (clean.length > 60) throw new Error("keep the name under 60 characters")
  const doc = parseDocument(text)
  if (!doc.hasIn(["ventures", id])) throw new Error(`no venture "${id}" in ventures.yml`)
  doc.setIn(["ventures", id, "name"], clean)
  const out = doc.toString(VENTURES_WRITE)
  parseVentures(out)
  return out
}

export function addVenture(text: string, id: string, folders: string[], name: string = titleCase(id)): string {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error(`"${id}" is not a venture slug`)
  const doc = parseDocument(text)
  if (doc.hasIn(["ventures", id])) throw new Error(`venture "${id}" already exists`)
  doc.setIn(["ventures", id], doc.createNode({ name, folders }))
  const out = doc.toString(VENTURES_WRITE)
  parseVentures(out)
  return out
}

/**
 * Where `folder` is claimed in `from`: literally (it is one of the listed
 * folders) or through a glob that covers it. Anything else is a stale click.
 */
function claim(doc: Document, from: string, folder: string): { literal: number } {
  if (!doc.hasIn(["ventures", from])) throw new Error(`no venture "${from}" in ventures.yml`)
  const folders = ((doc.getIn(["ventures", from, "folders"]) as { toJSON(): string[] } | undefined)?.toJSON() ?? []) as string[]
  const literal = folders.indexOf(folder)
  if (literal === -1 && !folders.some((g) => globMatcher(g)(expandHome(folder)))) {
    throw new Error(`"${folder}" is not one of ${from}'s folders`)
  }
  return { literal }
}

/** Take the folder out of `from` when it was listed literally; a venture left with no folders goes entirely. */
function release(doc: Document, from: string, literal: number): void {
  if (literal === -1) return
  doc.deleteIn(["ventures", from, "folders", literal])
  const left = doc.getIn(["ventures", from, "folders"]) as { items: unknown[] } | undefined
  if (!left || left.items.length === 0) doc.deleteIn(["ventures", from])
}

/**
 * Move a folder to another venture. A folder that only a glob covers is added
 * to the target and the glob stays: the ladder's longest-prefix rule routes it.
 */
export function moveFolder(text: string, folder: string, from: string, to: string): string {
  const doc = parseDocument(text)
  if (from === to) throw new Error("the folder is already there")
  if (!doc.hasIn(["ventures", to])) throw new Error(`no venture "${to}" in ventures.yml`)
  const { literal } = claim(doc, from, folder)
  const target = doc.getIn(["ventures", to, "folders"]) as { items: unknown[]; toJSON(): string[] } | undefined
  if (!target) doc.setIn(["ventures", to, "folders"], doc.createNode([folder]))
  else if (!target.toJSON().includes(folder)) doc.addIn(["ventures", to, "folders"], folder)
  release(doc, from, literal)
  const out = doc.toString(VENTURES_WRITE)
  parseVentures(out)
  return out
}

/** Split a folder out into a venture of its own, named from its slug. */
export function splitFolder(text: string, folder: string, from: string, newId: string): string {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(newId)) throw new Error(`"${newId}" is not a venture slug`)
  const doc = parseDocument(text)
  if (doc.hasIn(["ventures", newId])) throw new Error(`venture "${newId}" already exists`)
  const { literal } = claim(doc, from, folder)
  doc.setIn(["ventures", newId], doc.createNode({ name: titleCase(newId), folders: [folder] }))
  release(doc, from, literal)
  const out = doc.toString(VENTURES_WRITE)
  parseVentures(out)
  return out
}

/**
 * The Google Analytics properties a venture owns, replacing whatever it had.
 * An empty list removes the key, the same as the schema's default.
 */
export function setGaProperties(text: string, id: string, ids: string[]): string {
  const doc = parseDocument(text)
  if (!doc.hasIn(["ventures", id])) throw new Error(`no venture "${id}" in ventures.yml`)
  if (ids.length === 0) doc.deleteIn(["ventures", id, "ga_properties"])
  else doc.setIn(["ventures", id, "ga_properties"], doc.createNode([...new Set(ids)]))
  const out = doc.toString(VENTURES_WRITE)
  parseVentures(out)
  return out
}

export function editVentures(fn: (text: string) => string, path: string = venturesPath()): void {
  writeFileSync(path, fn(readFileSync(path, "utf8")))
}

/**
 * Git repos under the root that no venture's folders claim: what the founder
 * could add. Worktree checkouts (a .git file, not a directory) are not repos
 * of their own.
 */
export function unclaimedRepos(root: string, ventures: VentureConfig[]): string[] {
  const abs = expandHome(root)
  if (!existsSync(abs)) return []
  const claims = ventures.flatMap((v) => v.folders.map(globMatcher))
  return readdirSync(abs)
    .filter((name) => !name.startsWith("."))
    .filter((name) => {
      try {
        return statSync(join(abs, name, ".git")).isDirectory()
      } catch {
        return false
      }
    })
    .filter((name) => !claims.some((m) => m(join(abs, name))))
    .sort()
}
