import { execFile, execFileSync, spawn } from "node:child_process"
import { accessSync, constants, existsSync, readFileSync, realpathSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { orbitHome } from "@orbit/db/paths"
import { ALLOWED, checkCommand, GIT_PREFIX, proxyEnv, resolvesInside } from "./policy.ts"

// Runs an argv the command policy has allowed. The policy is the first wall; this is
// the second, for when the policy is wrong about what a program does:
// - spawn with no shell, stdin closed, and exactly proxyEnv() as the environment;
// - on macOS, inside sandbox-exec with a profile generated from sandbox.sb: exec only
//   of the allowlisted tools, reads only of the roots and system paths, no writes, no
//   network, and never secrets or git's alternates file;
// - a time limit that kills the whole process group, and a byte cap on output;
// - git runs with the repo's filter drivers switched off, because status, diff and
//   blame would otherwise run whatever command the repo's config names, and refuses a
//   repo whose blame.ignoreRevsFile points outside the roots.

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
// Not a URL built relative to import.meta.url: inside the Next server bundle webpack
// makes that an asset import whose URL object node:fs rejects. A bare import.meta.url is
// inlined as this source file's file:// URL, so the profile next to it is found.
const PROFILE = join(dirname(fileURLToPath(import.meta.url)), "sandbox.sb")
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
    const off = await repoConfigGuards(run, dir, roots, allowed)
    if (typeof off === "string") return refused(off)
    run = ["git", ...off, ...run.slice(1)]
  }

  const timeoutMs = limits.timeoutMs ?? 10_000
  const maxBytes = limits.maxBytes ?? 204_800
  const [file, args] = sandboxCommand(run, roots, allowed)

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

// Programs run by their real path, found on proxyEnv()'s fixed PATH, so the profile
// can allow exactly that binary. git is the binary in its own install prefix rather
// than /usr/bin/git: on macOS that is an xcrun shim that reads a cache in the user's
// temp folder and may spawn xcodebuild, neither of which the profile allows.
const resolved = new Map<string, string | undefined>()

function resolveProgram(name: string): string | undefined {
  if (!resolved.has(name)) resolved.set(name, name === "git" ? gitInstall()?.bin : onPath(name))
  return resolved.get(name)
}

function onPath(name: string): string | undefined {
  for (const d of (proxyEnv().PATH ?? "").split(delimiter)) {
    const p = join(d, name)
    try {
      accessSync(p, constants.X_OK)
      if (statSync(p).isFile()) return realpathSync.native(p)
    } catch {
      // not in this directory
    }
  }
  return undefined
}

let git: { bin: string; execPath: string; prefix: string } | null | undefined

function gitInstall(): { bin: string; execPath: string; prefix: string } | undefined {
  if (git === undefined) {
    git = null
    const shim = onPath("git")
    if (shim) {
      try {
        const execPath = realpathSync.native(
          execFileSync(shim, ["--exec-path"], { cwd: "/", env: proxyEnv(), encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] }).trim(),
        )
        const prefix = resolve(execPath, "..", "..")
        const own = join(prefix, "bin", "git")
        git = { bin: existsSync(own) ? realpathSync.native(own) : shim, execPath, prefix }
      } catch {
        git = { bin: shim, execPath: "", prefix: "" }
      }
    }
  }
  return git ?? undefined
}

let template: string | undefined

// The argv to spawn for `argv`, inside the sandbox when there is one. Exported so tests
// can run the generated profile on commands the policy would never allow.
export function sandboxCommand(argv: string[], roots: string[], allowed: Record<string, { subcommands?: string[] }> = ALLOWED): [string, string[]] {
  const [name, ...rest] = argv as [string, ...string[]]
  const prog = resolveProgram(name) ?? name
  if (!sandboxed) return [prog, rest]

  const params: string[] = []
  const param = (key: string, value: string) => {
    params.push("-D", `${key}=${value}`)
    return `(param "${key}")`
  }
  // The kernel matches the profile's paths after resolving symlinks, so every
  // parameter is a real path.
  param("HOME", realOr(process.env.HOME ?? homedir()))
  param("ORBIT_HOME", realOr(orbitHome()))

  const exec: string[] = []
  const read: string[] = []
  for (const [i, p] of Object.keys(allowed).entries()) {
    const bin = resolveProgram(p)
    if (!bin) continue
    const ref = param(`EXEC_${i}`, bin)
    exec.push(`(literal ${ref})`)
    read.push(`(literal ${ref})`)
    // Homebrew tools load their libraries from elsewhere in the brew tree.
    if (bin.startsWith("/opt/homebrew/")) read.push(`(subpath ${param(`BREW`, "/opt/homebrew")})`)
  }
  const g = Object.hasOwn(allowed, "git") ? gitInstall() : undefined
  if (g?.execPath) {
    exec.push(`(subpath ${param("GIT_EXEC_PATH", g.execPath)})`)
    read.push(`(subpath ${param("GIT_PREFIX", g.prefix)})`)
  }
  for (const [i, r] of roots.entries()) {
    try {
      read.push(`(subpath ${param(`ROOT_${i}`, realpathSync.native(r))})`)
    } catch {
      // A root that does not exist grants nothing.
    }
  }

  template ??= readFileSync(PROFILE, "utf8")
  // An empty (allow process-exec) would allow every exec, so a rule is written only
  // when it names something.
  const profile = template
    .replace(/^;;@EXEC$/m, exec.length ? `(allow process-exec ${[...new Set(exec)].join(" ")})` : "")
    .replace(/^;;@READ$/m, read.length ? `(allow file-read* ${[...new Set(read)].join(" ")})` : "")
  return [SANDBOX_EXEC, ["-p", profile, ...dedupeParams(params), prog, ...rest]]
}

// BREW may be added by several tools; each -D is passed once.
function dedupeParams(params: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (let i = 0; i < params.length; i += 2) {
    if (seen.has(params[i + 1]!)) continue
    seen.add(params[i + 1]!)
    out.push(params[i]!, params[i + 1]!)
  }
  return out
}

function realOr(p: string): string {
  try {
    return realpathSync.native(p)
  } catch {
    return p
  }
}

// Repo config that makes an allowed git command run or read something, which the
// policy cannot see because it lives in the repository being read:
// - filter.<name>.clean/smudge/process, which status, diff and blame run on any file
//   .gitattributes maps to that driver. A clean filter's output is what diff prints,
//   so one that cats a file outside the roots would leak it. Git treats an empty
//   command as no filter (verified for clean and process; with required=true and an
//   empty command git fails instead, so required is reset too). The names are only
//   known by asking the repo, so every key of every driver is overridden. `-c` splits
//   at the first "=", so a driver whose name contains one cannot be named on the
//   command line; such a repo is refused rather than run with the filter live.
// - blame.ignoreRevsFile: blame parses the file and dies quoting its first bad line,
//   so pointing it at any readable file leaks that line. It cannot be reset (see
//   GIT_PREFIX in policy.ts), so a value that resolves outside the roots is refused.
// Listed with the same prefix, environment and sandbox the command will run with.
async function repoConfigGuards(argv: string[], cwd: string, roots: string[], allowed: Record<string, { subcommands?: string[] }>): Promise<string[] | string> {
  const wt = argv[1 + GIT_PREFIX.length]
  if (!wt?.startsWith("--work-tree=")) return "could not find the repository the policy checked, so the command was refused"
  const top = wt.slice("--work-tree=".length)
  const [file, args] = sandboxCommand(["git", ...GIT_PREFIX, "config", "-z", "--get-regexp", "^(filter\\.|blame\\.ignorerevsfile$)"], roots, allowed)
  let listing: string
  try {
    listing = (await execFileP(file, args, { cwd: top, env: proxyEnv(), timeout: 5000, encoding: "utf8" })).stdout
  } catch (e) {
    // Exit 1 with no output is git config's "no matching keys".
    const x = e as { code?: unknown; stdout?: string; stderr?: string }
    if (x.code === 1 && !x.stdout) return []
    return `git: could not read the repository's config (${x.stderr?.trim().split("\n")[0] ?? String(e)}), so the command was refused`
  }
  const names = new Set<string>()
  for (const entry of listing.split("\0")) {
    const nl = entry.indexOf("\n")
    const key = nl === -1 ? entry : entry.slice(0, nl)
    const value = nl === -1 ? "" : entry.slice(nl + 1)
    if (key === "blame.ignorerevsfile") {
      // git resolves a relative value from the work tree top or the cwd depending on
      // setup; both must stay inside.
      if (value !== "" && !(resolvesInside(value, top, roots) && resolvesInside(value, cwd, roots)))
        return `git: the repository's blame.ignoreRevsFile ("${value}") is outside the venture's folders, so git cannot be run here`
      continue
    }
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
