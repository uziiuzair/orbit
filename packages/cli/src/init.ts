import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { expandHome, open, orbitHome } from "@orbit/db"
import { scaffoldVentures, venturesPath } from "@orbit/attribute"
import { configPath, loadConfig, projectsRoot, writeDefaultConfig } from "@orbit/daemon"

/** ventures.yml with nothing in it yet, for a machine with no projects root. */
const EMPTY_VENTURES = [
  "# Orbit ventures. Source of truth for venture ids and attribution rules. See docs/04.",
  "# Add a project from any folder with `orbit add <folder>`, or from the Ventures page.",
  "# `orbit add <folder> --venture <id>` adds another folder to a venture you already have.",
  "",
].join("\n")

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

/**
 * `orbit init`: create ~/.orbit, apply the DDL, and scaffold config.json and
 * ventures.yml. Never overwrites a file the founder may have edited; `--root` on an
 * existing config sets `projectsRoot` and leaves every other key as it was.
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
      ...(opts.root ? { projectsRoot: opts.root } : {}),
      ...(opts.vault ? { vault: opts.vault } : {}),
    })
    done.push(`wrote ${configPath()}`)
  } else if (opts.root) {
    // Asking for a root is the one edit init makes to an existing config: only that key changes.
    const raw = JSON.parse(readFileSync(configPath(), "utf8")) as Record<string, unknown>
    if (raw.projectsRoot !== opts.root) {
      writeFileSync(configPath(), JSON.stringify({ ...raw, projectsRoot: opts.root }, null, 2) + "\n")
      done.push(`set projectsRoot to ${opts.root} in ${configPath()}`)
    }
  }
  const config = loadConfig()

  const secrets = join(home, "secrets.env")
  if (!existsSync(secrets)) {
    writeFileSync(secrets, "# API keys, one KEY=value per line. chmod 600, never synced, never logged.\n", { mode: 0o600 })
    done.push(`wrote ${secrets} (600)`)
  }
  chmodSync(secrets, 0o600)

  if (!existsSync(venturesPath())) {
    const root = opts.root ?? projectsRoot(config)
    const abs = root === null ? "" : expandHome(root)
    if (root !== null && isDir(abs)) {
      const entries = readdirSync(abs)
        .filter((n) => !n.startsWith(".") && isDir(join(abs, n)))
        .map((name) => ({ name, isRepo: existsSync(join(abs, name, ".git")) }))
      writeFileSync(venturesPath(), scaffoldVentures(root, entries))
      done.push(`wrote ${venturesPath()} from ${entries.length} folders in ${root}`)
    } else {
      writeFileSync(venturesPath(), EMPTY_VENTURES)
      done.push(`wrote ${venturesPath()} (no ventures yet${root !== null ? `; ${root} is not a folder` : ""})`)
    }
  }

  const db = open()
  db.close()
  done.push(`database ready at ${join(home, "orbit.sqlite")}`)
  return done
}
