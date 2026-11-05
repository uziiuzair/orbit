import { execFile, execFileSync } from "node:child_process"
import { existsSync, statSync } from "node:fs"
import { join } from "node:path"
import { dbPath, failingBriefings, open, orbitHome, packageRoot, rfc3339, type DB } from "@orbit/db"
import { loadVentures, venturesPath } from "@orbit/attribute"
import { loadConfig, serviceKind, serviceState, type Run, type ServiceKind } from "@orbit/daemon"
import { loadToken } from "@orbit/collectors"
import { claudeDoctor } from "@orbit/llm"
import { sandboxed } from "@orbit/proxy"

export interface Check {
  name: string
  ok: boolean
  detail: string
}

function check(name: string, fn: () => string): Check {
  try {
    return { name, ok: true, detail: fn() }
  } catch (e) {
    return { name, ok: false, detail: (e as Error).message.split("\n")[0] ?? "failed" }
  }
}

/** `claude auth status` reads the local login only; it never calls a model. */
function authStatus(): Promise<{ loggedIn: boolean; method?: string } | null> {
  return new Promise((resolve) => {
    execFile("claude", ["auth", "status"], { encoding: "utf8", timeout: 10_000 }, (err, stdout) => {
      if (err && !stdout) return resolve(null)
      try {
        const j = JSON.parse(stdout) as { loggedIn?: boolean; authMethod?: string }
        resolve({ loggedIn: j.loggedIn === true, method: j.authMethod })
      } catch {
        resolve(null)
      }
    })
  })
}

async function claudeChecks(): Promise<Check[]> {
  const v = await claudeDoctor()
  if (!v.ok) return [{ name: "claude CLI", ok: false, detail: v.detail }]
  const a = await authStatus()
  const login: Check = a === null
    ? { name: "claude login", ok: true, detail: "present; login state not reported by this version" }
    : a.loggedIn
      ? { name: "claude login", ok: true, detail: a.method ?? "logged in" }
      : { name: "claude login", ok: false, detail: "not logged in; run `claude` and sign in" }
  return [{ name: "claude CLI", ok: true, detail: v.detail }, login]
}

/**
 * How to rebuild the native module from source. better-sqlite3 13 ships prebuilt
 * binaries and has no install script, so `npm rebuild` and `pnpm rebuild` do nothing;
 * its own build-release script compiles build/Release/better_sqlite3.node, which it
 * loads when no prebuilt binary fits. The folder is the package's own nested copy (an
 * install) or the checkout's, from where Orbit runs; else under npm's global root.
 * `from` is where packageRoot starts looking (tests).
 */
export function rebuildHint(from?: string): string {
  let root: string | null = null
  try {
    root = packageRoot(from).root
  } catch {
    // fall back to the global install
  }
  const dir = root ? `"${join(root, "node_modules", "better-sqlite3")}"` : `"$(npm root -g)/@ooozzy/orbit/node_modules/better-sqlite3"`
  return `npm run build-release --prefix ${dir}`
}

/**
 * The OS sandbox around agent commands is macOS only. Elsewhere its absence is expected,
 * so only a Mac without /usr/bin/sandbox-exec fails.
 */
export function sandboxCheck(platform: NodeJS.Platform = process.platform, available: boolean = sandboxed): Check {
  const name = "sandbox-exec"
  if (platform !== "darwin") return { name, ok: true, detail: "not on macOS; agent commands run behind the command policy only" }
  if (!available) return { name, ok: false, detail: "missing /usr/bin/sandbox-exec; agent commands run without the OS sandbox" }
  return { name, ok: true, detail: "available" }
}

/**
 * The background service. Not installed is fine (`orbit start --foreground` works);
 * installed but not running means launchd or systemd keeps failing to start it.
 */
export function serviceCheck(kind: ServiceKind | null = serviceKind(), run?: Run, home?: string): Check {
  const name = "background service"
  if (!kind) return { name, ok: true, detail: `not available on ${process.platform}; use \`orbit start --foreground\`` }
  const s = serviceState(kind, run, home)
  if (s.state === "running") return { name, ok: true, detail: `running${s.pid ? ` (pid ${s.pid})` : ""}` }
  if (s.state === "absent") return { name, ok: true, detail: "not installed (orbit start)" }
  return { name, ok: false, detail: `installed but not running; see ${join(orbitHome(), "out", "service.err.log")}` }
}

/** Everything above can be healthy while every briefing fails; this is what says so. */
export function briefingCheck(db: DB, now: Date = new Date()): Check {
  const name = "recent briefings"
  const failing = failingBriefings(db, rfc3339(new Date(now.getTime() - 7 * 86_400_000)))
  const first = failing[0]
  if (!first) return { name, ok: true, detail: "none failing" }
  const why = (first.error ?? `the run ended ${first.status}`).split("\n")[0]!.slice(0, 120)
  return { name, ok: false, detail: `${failing.length} failing; ${first.venture_id}: ${why}` }
}

export async function doctor(): Promise<Check[]> {
  return [
    check("node >= 22", () => {
      const major = Number(process.versions.node.split(".")[0])
      if (major < 22) throw new Error(`node ${process.versions.node}`)
      return process.versions.node
    }),
    check("better-sqlite3 loads", () => {
      try {
        const db = open(":memory:")
        db.close()
        return "native module ok"
      } catch (e) {
        // check() keeps the first line only, so the hint goes on it.
        throw new Error(`${(e as Error).message.split("\n")[0]}; rebuild with: ${rebuildHint()}`)
      }
    }),
    check("git on PATH", () => execFileSync("git", ["--version"], { encoding: "utf8" }).trim()),
    check("~/.orbit exists", () => {
      if (!existsSync(orbitHome())) throw new Error("run `orbit init`")
      return orbitHome()
    }),
    check("config.json valid", () => `port ${loadConfig().port}`),
    check("ventures.yml valid", () => {
      if (!existsSync(venturesPath())) throw new Error("missing; run `orbit init`")
      return `${loadVentures().length} ventures`
    }),
    check("secrets.env is 600", () => {
      const p = join(orbitHome(), "secrets.env")
      if (!existsSync(p)) throw new Error("missing; run `orbit init`")
      const mode = statSync(p).mode & 0o777
      if (mode !== 0o600) throw new Error(`mode ${mode.toString(8)}; chmod 600 ${p}`)
      return "ok"
    }),
    check("database integrity", () => {
      if (!existsSync(dbPath())) throw new Error("missing; run `orbit init`")
      const db = open()
      const r = db.pragma("integrity_check", { simple: true })
      db.close()
      if (r !== "ok") throw new Error(String(r))
      return "ok"
    }),
    ...(await claudeChecks()),
    // Through check(): a native module that will not load must reach the hint above, not throw.
    check("recent briefings", () => {
      if (!existsSync(dbPath())) return "no database yet"
      const db = open()
      try {
        const c = briefingCheck(db)
        if (!c.ok) throw new Error(c.detail)
        return c.detail
      } finally {
        db.close()
      }
    }),
    // Without it the agent's exec tool still runs, but only behind the command policy.
    sandboxCheck(),
    serviceCheck(),
    // Not an error: GA is optional, and the venture page hides traffic without it.
    check("google analytics", () => (loadToken() ? "token present" : "not connected (orbit connect ga)")),
  ]
}
