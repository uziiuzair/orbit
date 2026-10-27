import { closeSync, openSync, readSync } from "node:fs"

// The one place Orbit reads Claude Code's JSONL transcript format (an unstable surface,
// CLAUDE.md). All it needs to know is who wrote a session file: the founder at the
// terminal, or a headless run through the SDK entrypoint (Orbit's own briefings, and
// any other tool driving `claude -p`). A briefing must never read a headless run's
// transcript: it would quote an earlier run's unverified prose back as evidence, and
// count a briefing as the founder working.

// A headless run's first record is its prompt (a queue-operation line holding the whole
// briefing prompt, 15 KB and more), so the entrypoint field is usually well past the
// first 4 KB. Read in chunks until the first entrypoint key shows up, never past this.
const SCAN_LIMIT_BYTES = 256 * 1024
const CHUNK_BYTES = 16 * 1024

// Only a real key matches: the same text inside a JSON string has its quotes escaped
// (\"entrypoint\":\"sdk-cli\"), so a prompt that mentions it is never mistaken for one.
const ENTRYPOINT = /"entrypoint"\s*:\s*"([^"\\]*)"/

/** The entrypoint of the first record that names one, or null if none does early on. */
export function transcriptEntrypoint(path: string): string | null {
  let fd: number
  try {
    fd = openSync(path, "r")
  } catch {
    return null
  }
  try {
    const buf = Buffer.alloc(SCAN_LIMIT_BYTES)
    let filled = 0
    while (filled < SCAN_LIMIT_BYTES) {
      const n = readSync(fd, buf, filled, Math.min(CHUNK_BYTES, SCAN_LIMIT_BYTES - filled), filled)
      if (n === 0) break
      filled += n
      const m = ENTRYPOINT.exec(buf.subarray(0, filled).toString("utf8"))
      if (m) return m[1]!
    }
    return null
  } catch {
    return null
  } finally {
    closeSync(fd)
  }
}

/** True for a session file written by a headless SDK run rather than the founder. */
export function isHeadlessTranscript(path: string): boolean {
  return path.endsWith(".jsonl") && transcriptEntrypoint(path) === "sdk-cli"
}
