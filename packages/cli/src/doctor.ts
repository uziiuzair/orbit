import { execFileSync } from "node:child_process"
import { existsSync, statSync } from "node:fs"
import { join } from "node:path"
import { dbPath, open, orbitHome } from "@orbit/db"
import { loadVentures, venturesPath } from "@orbit/attribute"
import { loadConfig } from "@orbit/daemon"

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

export function doctor(): Check[] {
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
        throw new Error(`${(e as Error).message}; rebuild with: pnpm rebuild better-sqlite3`)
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
  ]
}
