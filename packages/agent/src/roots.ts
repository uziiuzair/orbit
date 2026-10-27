import { readdirSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { VentureConfig } from "@orbit/attribute"
import { listWorktrees, repoFolders } from "@orbit/collectors"
import { isHeadlessTranscript } from "./transcripts.ts"

// The folders an agent run may look at for one venture: what the founder built
// (each repo folder and its linked worktrees) and what the founder said while
// building it (the Claude Code session transcripts for each of those checkouts).
// Everything the command proxy and read_file allow is contained in these.
// Headless runs (briefings included) are not the founder talking: a session folder
// holding nothing but their transcripts is left out, and read_file refuses one found
// in a folder that is kept.

/**
 * Claude Code's project directory name for a working directory: every
 * character that is not a letter or digit becomes "-", so a "/." pair turns
 * into "--". Checked against the real names in ~/.claude/projects, which hold
 * nothing but letters, digits and dashes.
 */
export function encodeClaudeProjectDir(absPath: string): string {
  return absPath.replace(/[^A-Za-z0-9]/g, "-")
}

export function rootsFor(venture: VentureConfig, claudeProjects: string = join(homedir(), ".claude", "projects")): string[] {
  const checkouts: string[] = []
  const worktreeSet = new Set<string>()
  for (const folder of repoFolders(venture.folders)) {
    checkouts.push(folder)
    let worktrees: string[] = []
    try {
      // The first entry is the main checkout itself.
      worktrees = listWorktrees(folder).slice(1).map((w) => w.path)
    } catch {
      // A repo git cannot read still has its own folder as a root.
    }
    for (const w of worktrees) {
      if (!isDir(w)) continue
      checkouts.push(w)
      worktreeSet.add(w)
    }
  }
  const unique = [...new Set(checkouts)]
  const sessions = unique.map((c) => join(claudeProjects, encodeClaudeProjectDir(c))).filter(isDir)
  // Worktrees removed after merging leave their session dirs behind, and that is where
  // a merged lane's story lives. The prefix keeps the "--claude-worktrees-" part so a
  // sibling folder (arlo-desktop beside arlo) never matches.
  const prefixes = unique.filter((c) => !worktreeSet.has(c)).map((c) => encodeClaudeProjectDir(c) + "--claude-worktrees-")
  let names: string[] = []
  try {
    names = readdirSync(claudeProjects).sort()
  } catch {
    // No Claude Code projects folder: no transcripts to add.
  }
  for (const n of names) {
    if (prefixes.some((p) => n.startsWith(p))) {
      const dir = join(claudeProjects, n)
      if (isDir(dir)) sessions.push(dir)
    }
  }
  return [...unique, ...[...new Set(sessions)].filter((d) => !onlyHeadless(d))]
}

/** True when the folder has session files and every one was written by a headless run. */
function onlyHeadless(dir: string): boolean {
  let names: string[]
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".jsonl"))
  } catch {
    return false
  }
  return names.length > 0 && names.every((n) => isHeadlessTranscript(join(dir, n)))
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}
