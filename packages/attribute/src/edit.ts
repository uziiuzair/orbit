import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { parseDocument } from "yaml"
import { expandHome } from "@orbit/db"
import { globMatcher, parseVentures, titleCase, venturesPath, type VentureConfig } from "./ventures.ts"

/**
 * Edits to ventures.yml made from the UI. They go through the yaml Document
 * API so the founder's comments and ordering survive, and every result is
 * re-parsed before it is written: a bad edit never reaches the file.
 */

export function setTracked(text: string, id: string, track: boolean): string {
  const doc = parseDocument(text)
  if (!doc.hasIn(["ventures", id])) throw new Error(`no venture "${id}" in ventures.yml`)
  // `track: true` is the default, so turning a venture back on removes the
  // key rather than leaving noise in a file the founder reads.
  if (track) doc.deleteIn(["ventures", id, "track"])
  else doc.setIn(["ventures", id, "track"], false)
  const out = doc.toString()
  parseVentures(out)
  return out
}

export function addVenture(text: string, id: string, folders: string[], name: string = titleCase(id)): string {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error(`"${id}" is not a venture slug`)
  const doc = parseDocument(text)
  if (doc.hasIn(["ventures", id])) throw new Error(`venture "${id}" already exists`)
  doc.setIn(["ventures", id], doc.createNode({ name, folders }))
  const out = doc.toString()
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
