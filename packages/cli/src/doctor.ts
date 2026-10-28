import { execFile, execFileSync } from "node:child_process"
import { existsSync, statSync } from "node:fs"
import { join } from "node:path"
import { dbPath, open, orbitHome, packageRoot } from "@orbit/db"
import { loadVentures, venturesPath } from "@orbit/attribute"
import { loadConfig } from "@orbit/daemon"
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
 * How to rebuild the native module: npm built it for an install, pnpm for a checkout.
 * An install rebuilds the package's own nested better-sqlite3 (`npm rebuild -g` does not
 * reach it), so the hint names the package folder: the one Orbit runs from when it can
 * find it, else npm's global root. `from` is where packageRoot starts looking (tests).
 */
export function rebuildHint(from?: string): string {
  let layout: { root: string; kind: "installed" | "checkout" } | null = null
  try {
    layout = packageRoot(from)
  } catch {
    // keep the npm hint
  }
  if (layout?.kind === "checkout") return "pnpm rebuild better-sqlite3"
  const dir = layout ? `"${layout.root}"` : `"$(npm root -g)/@ooozzy/orbit"`
  return `npm rebuild --prefix ${dir} better-sqlite3`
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
        throw new Error(`${(e as Error).message}; rebuild with: ${rebuildHint()}`)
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
    // Without it the agent's exec tool still runs, but only behind the command policy.
    sandboxCheck(),
    // Not an error: GA is optional, and the venture page hides traffic without it.
    check("google analytics", () => (loadToken() ? "token present" : "not connected (orbit connect ga)")),
  ]
}
