import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"

/**
 * The one reader of Claude Code's ~/.claude.json (CLAUDE.md: unstable surfaces are
 * parsed in exactly one adapter file). Orbit only reads it, never writes it: the file
 * belongs to Claude Code and its shape can change without notice.
 *
 * What is read: `projects[<absolute path>].hasTrustDialogAccepted`. `claude --worktree`
 * refuses to start in a folder whose trust dialog was never accepted, so a Fix that
 * would create a worktree there opens plain `claude` first. A folder counts as trusted
 * when it or a folder above it is marked accepted. When the file is missing or does not
 * parse, nothing is known and the folder is assumed trusted (Orbit behaves as before);
 * only a file that parses and does not mark the folder accepted makes it untrusted.
 * Exported as "@orbit/llm/claude-trust", dependency-free beyond node built-ins.
 */

export interface TrustDeps {
  /** Defaults to the user's home folder. */
  home?: string
  /** Reads a file as text, null when it cannot be read. */
  read?: (path: string) => string | null
}

const readText = (p: string): string | null => {
  try {
    return readFileSync(p, "utf8")
  } catch {
    return null
  }
}

export function claudeTrusted(cwd: string, deps: TrustDeps = {}): boolean {
  const text = (deps.read ?? readText)(join(deps.home ?? homedir(), ".claude.json"))
  if (text === null) return true
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return true
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return true
  const projects = (parsed as { projects?: unknown }).projects
  if (projects === null || typeof projects !== "object") return false
  const table = projects as Record<string, unknown>
  for (let d = resolve(cwd); ; d = dirname(d)) {
    const entry = table[d]
    if (entry && typeof entry === "object" && (entry as { hasTrustDialogAccepted?: unknown }).hasTrustDialogAccepted === true) return true
    if (dirname(d) === d) return false
  }
}
