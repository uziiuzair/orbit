import { execFile, spawn } from "node:child_process"
import { existsSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { ALLOWED, checkCommand, GIT_PREFIX, proxyEnv } from "./policy.ts"

// Runs an argv the command policy has allowed. The policy is the first wall; this is
// the second, for when the policy is wrong about what a program does:
// - spawn with no shell, stdin closed, and exactly proxyEnv() as the environment;
// - on macOS, inside sandbox-exec with sandbox.sb (no writes, no network, no reads of
//   secrets or of git's alternates file);
// - a time limit that kills the whole process group, and a byte cap on output;
// - git runs with the repo's filter drivers switched off, because status, diff and
//   blame would otherwise run whatever command the repo's config names.

export interface ExecResult {
  ok: boolean
  exit: number | null
  stdout: string
  stderr: string
  truncated: boolean
  timed_out: boolean
  refused?: string
  duration_ms: number
}

export interface Limits {
  timeoutMs?: number
  maxBytes?: number
}

const SANDBOX_EXEC = "/usr/bin/sandbox-exec"
const PROFILE = fileURLToPath(new URL("./sandbox.sb", import.meta.url))
const TRUNCATED = "\n[output truncated by Orbit]"

// False when the sandbox wall is missing (not macOS, or sandbox-exec removed): commands
// still run behind the policy alone, and `orbit doctor` reports it.
export const sandboxed = process.platform === "darwin" && existsSync(SANDBOX_EXEC)

const execFileP = promisify(execFile)

export async function runProxied(
  argv: string[],
  cwd: string,
  roots: string[],
  limits: Limits = {},
  allowed: Record<string, { subcommands?: string[] }> = ALLOWED,
): Promise<ExecResult> {
  const t0 = performance.now()
  const elapsed = () => Math.round(performance.now() - t0)
  const refused = (reason: string): ExecResult => ({
    ok: false, exit: null, stdout: "", stderr: "", truncated: false, timed_out: false, refused: reason, duration_ms: elapsed(),
  })

  const verdict = checkCommand(argv, cwd, roots, allowed)
  if (!verdict.ok) return refused(verdict.reason)
  let run = verdict.argv
  // The policy resolved and checked the real cwd; run there, not through a symlink.
  const dir = realpathSync.native(cwd)
  if (run[0] === "git") {
    const off = await filterOverrides(run)
    if (typeof off === "string") return refused(off)
    run = ["git", ...off, ...run.slice(1)]
  }

  const timeoutMs = limits.timeoutMs ?? 10_000
  const maxBytes = limits.maxBytes ?? 204_800
  const [file, args] = sandboxWrap(run)

  return new Promise((resolve) => {
    // detached puts the child at the head of its own process group, so the time limit
    // can kill everything it forked, not only the direct child.
    const child = spawn(file, args, { cwd: dir, env: proxyEnv(), stdio: ["ignore", "pipe", "pipe"], detached: true, shell: false })
    const out = new Capped(maxBytes)
    const err = new Capped(maxBytes)
    let timedOut = false
    let killedForSize = false
    let spawnError: Error | undefined
    let settled = false

    const killGroup = () => {
      if (child.pid === undefined) return
      try {
        process.kill(-child.pid, "SIGKILL")
      } catch {
        // ESRCH: the group is already gone.
      }
    }
    // Past the cap there is nothing more Orbit will show, so stop the program rather
    // than let it run to the time limit (the same as `| head` closing the pipe).
    const onData = (buf: Capped) => (chunk: Buffer) => {
      if (buf.push(chunk) && !killedForSize) {
        killedForSize = true
        killGroup()
      }
    }
    child.stdout.on("data", onData(out))
    child.stderr.on("data", onData(err))

    const timer = setTimeout(() => {
      timedOut = true
      killGroup()
    }, timeoutMs)

    const finish = (code: number | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      const truncated = out.truncated || err.truncated
      resolve({
        ok: !timedOut && spawnError === undefined && (code === 0 || (killedForSize && code === null)),
        exit: code,
        stdout: out.text(),
        stderr: spawnError ? `${err.text()}${spawnError.message}` : err.text(),
        truncated,
        timed_out: timedOut,
        duration_ms: elapsed(),
      })
    }

    child.on("error", (e) => {
      spawnError = e
      if (child.pid === undefined) finish(null)
    })
    // The direct child is done; anything it left running in its group goes too, which
    // also lets "close" fire (a lingering grandchild would hold the pipes open).
    child.on("exit", killGroup)
    child.on("close", (code) => finish(code))
  })
}

function sandboxWrap(argv: string[]): [string, string[]] {
  const [prog, ...rest] = argv as [string, ...string[]]
  if (!sandboxed) return [prog, rest]
  // The kernel matches the profile's paths after resolving symlinks, so the
  // parameters must be real paths too. orbitHome() lives in @orbit/db, which the proxy
  // does not depend on; this is the same rule.
  const home = realOr(process.env.HOME ?? homedir())
  const orbit = realOr(process.env.ORBIT_HOME ?? join(homedir(), ".orbit"))
  return [SANDBOX_EXEC, ["-D", `HOME=${home}`, "-D", `ORBIT_HOME=${orbit}`, "-f", PROFILE, prog, ...rest]]
}

function realOr(p: string): string {
  try {
    return realpathSync.native(p)
  } catch {
    return p
  }
}

// A repo's config can define filter.<name>.clean/smudge/process, which status, diff
// and blame run on any file .gitattributes maps to that driver. A clean filter's output
// is what diff prints, so one that cats a file outside the roots would leak it. Git
// treats an empty command as no filter (verified for clean and process; with
// required=true and an empty command git fails instead, so required is reset too). The
// names are only known by asking the repo, so this lists them with the same prefix and
// environment the command will run with, and overrides every key of every driver.
//
// `-c` splits at the first "=", so a driver whose name contains one cannot be named
// on the command line; such a repo is refused rather than run with the filter live.
async function filterOverrides(argv: string[]): Promise<string[] | string> {
  const wt = argv[1 + GIT_PREFIX.length]
  if (!wt?.startsWith("--work-tree=")) return "could not find the repository the policy checked, so the command was refused"
  const top = wt.slice("--work-tree=".length)
  const [file, args] = sandboxWrap(["git", ...GIT_PREFIX, "config", "-z", "--get-regexp", "^filter\\."])
  let listing: string
  try {
    listing = (await execFileP(file, args, { cwd: top, env: proxyEnv(), timeout: 5000, encoding: "utf8" })).stdout
  } catch (e) {
    // Exit 1 with no output is git config's "no matching keys".
    const x = e as { code?: unknown; stdout?: string; stderr?: string }
    if (x.code === 1 && !x.stdout) return []
    return `git: could not read the repository's filter drivers (${x.stderr?.trim().split("\n")[0] ?? String(e)}), so the command was refused`
  }
  const names = new Set<string>()
  for (const entry of listing.split("\0")) {
    const key = entry.split("\n")[0]!
    const m = /^filter\.(.+)\.[^.]+$/.exec(key)
    if (m) names.add(m[1]!)
  }
  const out: string[] = []
  for (const name of names) {
    if (name.includes("=")) return `git: the repository defines a filter driver named "${name}", which Orbit cannot switch off, so git cannot be run here`
    for (const k of ["clean=", "smudge=", "process=", "required=false"]) out.push("-c", `filter.${name}.${k}`)
  }
  return out
}

// Keeps the first maxBytes of a stream and notes whether anything was dropped.
class Capped {
  private chunks: Buffer[] = []
  private size = 0
  truncated = false
  constructor(private readonly max: number) {}

  // True once the cap has been passed.
  push(chunk: Buffer): boolean {
    const room = this.max - this.size
    if (chunk.length > room) {
      if (room > 0) this.chunks.push(chunk.subarray(0, room))
      this.size = this.max
      this.truncated = true
    } else {
      this.chunks.push(chunk)
      this.size += chunk.length
    }
    return this.truncated
  }

  text(): string {
    const s = Buffer.concat(this.chunks).toString("utf8")
    return this.truncated ? s + TRUNCATED : s
  }
}
