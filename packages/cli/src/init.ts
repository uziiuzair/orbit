import { chmodSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { expandHome, open, orbitHome } from "@orbit/db"
import { scaffoldVentures, venturesPath } from "@orbit/attribute"
import { configPath, loadConfig, writeDefaultConfig } from "@orbit/daemon"

/**
 * `orbit init`: create ~/.orbit, apply the DDL, and scaffold config.json and
 * ventures.yml. Never overwrites a file the founder may have edited.
 */
export function init(opts: { root?: string; vault?: string }): string[] {
  const done: string[] = []
  const home = orbitHome()
  for (const d of [home, join(home, "out"), join(home, "inbox"), join(home, "hooks"), join(home, "tokens")]) {
    mkdirSync(d, { recursive: true, mode: 0o700 })
  }
  chmodSync(join(home, "tokens"), 0o700)

  if (!existsSync(configPath())) {
    writeDefaultConfig({
      ...(opts.root ? { ooozzyRoot: opts.root } : {}),
      ...(opts.vault ? { vault: opts.vault } : {}),
    })
    done.push(`wrote ${configPath()}`)
  }
  const config = loadConfig()

  const secrets = join(home, "secrets.env")
  if (!existsSync(secrets)) {
    writeFileSync(secrets, "# API keys, one KEY=value per line. chmod 600, never synced, never logged.\n", { mode: 0o600 })
    done.push(`wrote ${secrets} (600)`)
  }
  chmodSync(secrets, 0o600)

  if (!existsSync(venturesPath())) {
    const root = expandHome(config.ooozzyRoot)
    const entries = readdirSync(root)
      .filter((n) => !n.startsWith(".") && statSync(join(root, n)).isDirectory())
      .map((name) => ({ name, isRepo: existsSync(join(root, name, ".git")) }))
    writeFileSync(venturesPath(), scaffoldVentures(config.ooozzyRoot, entries))
    done.push(`wrote ${venturesPath()} from ${entries.length} folders in ${config.ooozzyRoot}`)
  }

  const db = open()
  db.close()
  done.push(`database ready at ${join(home, "orbit.sqlite")}`)
  return done
}
