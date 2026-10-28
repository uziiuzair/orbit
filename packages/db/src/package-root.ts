import { existsSync, readFileSync, realpathSync } from "node:fs"
import { dirname, join, resolve } from "node:path"

export type PackageLayout = { root: string; kind: "installed" | "checkout" }

const PACKAGE_NAME = "@ooozzy/orbit"
const NOT_FOUND = "Orbit could not find its own files. Reinstall with npm i -g @ooozzy/orbit."

/**
 * Where Orbit's own files live: an npm install (package.json named @ooozzy/orbit beside
 * dist/cli.js) or a pnpm checkout (pnpm-workspace.yaml). Never derived from this module's
 * location: inside the Next server bundle that points into .next/server/chunks. Order:
 * ORBIT_PKG (the daemon sets it for its web child) when it holds dist/cli.js, the walk up
 * for an install, ORBIT_REPO, the walk up for a checkout. The walks start at `from` when
 * given, else at the running script's real folder (npm's bin/orbit is a symlink into the
 * package) and then the working directory.
 */
export function packageRoot(from?: string): PackageLayout {
  const pkg = process.env.ORBIT_PKG
  if (pkg && existsSync(join(pkg, "dist", "cli.js"))) return { root: resolve(pkg), kind: "installed" }
  const starts = from !== undefined ? [resolve(from)] : [...(process.argv[1] ? [dirname(realOrResolved(process.argv[1]))] : []), process.cwd()]
  for (const start of starts) {
    const root = walkUp(start, isInstalled)
    if (root) return { root, kind: "installed" }
  }
  const repo = process.env.ORBIT_REPO
  if (repo && isCheckout(repo)) return { root: resolve(repo), kind: "checkout" }
  for (const start of starts) {
    const root = walkUp(start, isCheckout)
    if (root) return { root, kind: "checkout" }
  }
  throw new Error(NOT_FOUND)
}

const ASSETS = {
  installed: { migrations: ["dist", "migrations"], "sandbox.sb": ["dist", "sandbox.sb"], web: ["dist", "web"] },
  checkout: { migrations: ["packages", "db", "migrations"], "sandbox.sb": ["packages", "proxy", "src", "sandbox.sb"], web: ["apps", "web"] },
} as const

/**
 * A shipped file or folder. `web` is the standalone server's folder (holding server.js)
 * when installed, and the Next app's source folder in a checkout.
 */
export function assetPath(name: "migrations" | "sandbox.sb" | "web"): string {
  const { root, kind } = packageRoot()
  return join(root, ...ASSETS[kind][name])
}

// Node keeps argv[1] as typed, symlinks included.
function realOrResolved(p: string): string {
  try {
    return realpathSync(p)
  } catch {
    return resolve(p)
  }
}

function walkUp(start: string, match: (dir: string) => boolean): string | null {
  for (let d = start; ; d = dirname(d)) {
    if (match(d)) return d
    if (dirname(d) === d) return null
  }
}

// A checkout that has run the build also has dist/cli.js beside a package.json of the
// same name; pnpm-workspace.yaml (never shipped) keeps it a checkout.
function isInstalled(dir: string): boolean {
  if (!existsSync(join(dir, "dist", "cli.js")) || existsSync(join(dir, "pnpm-workspace.yaml"))) return false
  try {
    return (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name?: unknown }).name === PACKAGE_NAME
  } catch {
    return false
  }
}

function isCheckout(dir: string): boolean {
  return existsSync(join(dir, "pnpm-workspace.yaml"))
}
