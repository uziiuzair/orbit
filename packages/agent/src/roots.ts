import { statSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { VentureConfig } from "@orbit/attribute"
import { listWorktrees, repoFolders } from "@orbit/collectors"

// The folders an agent run may look at for one venture: what the founder built
// (each repo folder and its linked worktrees) and what the founder said while
// building it (the Claude Code session transcripts for each of those checkouts).
// Everything the command proxy and read_file allow is contained in these.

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
  for (const folder of repoFolders(venture.folders)) {
    checkouts.push(folder)
    let worktrees: string[] = []
    try {
      // The first entry is the main checkout itself.
      worktrees = listWorktrees(folder).slice(1).map((w) => w.path)
    } catch {
      // A repo git cannot read still has its own folder as a root.
    }
    for (const w of worktrees) if (isDir(w)) checkouts.push(w)
  }
  const unique = [...new Set(checkouts)]
  const sessions = unique.map((c) => join(claudeProjects, encodeClaudeProjectDir(c))).filter(isDir)
  return [...unique, ...sessions]
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}
