import { closeSync, openSync, readFileSync, statSync, unlinkSync, writeSync } from "node:fs"

// One briefing at a time on the machine (D15), across processes: the web server's queue
// serialises its own runs, but `orbit brief` from a terminal, a second server, or a run
// the watchdog gave up on but that is still going all live outside that queue. A lock
// file created with O_EXCL holds the slot; it names its owner's pid so a lock left by a
// process that died is taken over instead of blocking every run after it.

const UNWRITTEN_GRACE_MS = 10_000

/** Takes the lock, or returns null when a live process holds it. The result releases it. */
export function acquireRunLock(path: string): (() => void) | null {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(path, "wx", 0o600)
      try {
        writeSync(fd, `${process.pid}\n`)
      } finally {
        closeSync(fd)
      }
      return () => release(path)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e
    }
    if (holderAlive(path)) return null
    // Stale: its owner is gone. Remove it and try once more; if another process wins
    // that race, the second open fails and its pid is alive.
    try {
      unlinkSync(path)
    } catch {
      // Already removed by whoever is taking it over.
    }
  }
  return null
}

function holderAlive(path: string): boolean {
  let pid: number
  try {
    pid = Number.parseInt(readFileSync(path, "utf8").trim(), 10)
  } catch {
    // Vanished between the failed open and this read: not held.
    return false
  }
  // A lock with no pid may be mid-write by its owner, so it is held for a few seconds;
  // after that its owner died between creating and writing it.
  if (!Number.isInteger(pid) || pid <= 0) {
    try {
      return Date.now() - statSync(path).mtimeMs < UNWRITTEN_GRACE_MS
    } catch {
      return false
    }
  }
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    // EPERM: the process exists but belongs to someone else.
    return (e as NodeJS.ErrnoException).code === "EPERM"
  }
}

/** Removes the lock only while it is still this process's, never a successor's. */
function release(path: string): void {
  try {
    if (readFileSync(path, "utf8").trim() !== String(process.pid)) return
    unlinkSync(path)
  } catch {
    // Already gone.
  }
}
