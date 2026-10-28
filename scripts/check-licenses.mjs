// D10: fail if any production dependency carries a source-available licence.
//   node scripts/check-licenses.mjs           reads `pnpm -r licenses list --prod --json` on stdin
//   node scripts/check-licenses.mjs <dir>     reads every package installed under <dir>
//                                             (the pack check points it at the installed tarball)
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const BANNED = /^(Elastic|BUSL|BSL|FSL|PolyForm|SSPL|Commons-Clause)/i
export const UNKNOWN = "UNKNOWN"

/**
 * Whether a licence string names a banned licence anywhere in it. Each SPDX term is
 * tested on its own, so `MIT OR BUSL-1.1` and `(MIT OR Elastic-2.0)` are caught too.
 * @param {string} license
 */
export function isBanned(license) {
  return license
    .split(/[\s()]+/)
    .filter((t) => t !== "" && !/^(OR|AND|WITH)$/i.test(t))
    .some((t) => BANNED.test(t))
}

/**
 * The verdict on a `{ licence: packages[] }` map: banned packages, packages whose
 * licence is unknown, and the licences seen.
 * @param {Record<string, { name: string, versions?: string[] }[]>} byLicense
 */
export function checkLicenses(byLicense) {
  const label = (license, p) => `${p.name}@${p.versions?.join(",")} (${license})`
  const banned = Object.entries(byLicense)
    .filter(([license]) => isBanned(license))
    .flatMap(([license, pkgs]) => pkgs.map((p) => label(license, p)))
  const unknown = (byLicense[UNKNOWN] ?? []).map((p) => `${p.name}@${p.versions?.join(",")}`)
  return { banned, unknown, licenses: Object.keys(byLicense) }
}

/** The manifest's licence, in any of the shapes npm has accepted over the years. */
export function licenseOf(manifest) {
  const l = manifest.license ?? manifest.licenses
  if (typeof l === "string" && l.trim() !== "") return l
  if (Array.isArray(l)) return l.map((x) => (typeof x === "string" ? x : x?.type)).filter(Boolean).join(" OR ") || UNKNOWN
  if (l && typeof l === "object" && typeof l.type === "string") return l.type
  return UNKNOWN
}

/**
 * Every package folder under `dir`: any folder inside a node_modules (or a scope inside
 * one) whose package.json has a name. Symlinks are skipped; npm installs none here.
 * @param {string} dir
 * @returns {Record<string, { name: string, versions: string[] }[]>}
 */
export function licensesUnder(dir) {
  /** @type {Map<string, Map<string, Set<string>>>} */
  const found = new Map()
  const walk = (d) => {
    const parent = basename(dirname(d))
    const inModules = parent === "node_modules" || (parent.startsWith("@") && basename(dirname(dirname(d))) === "node_modules")
    const manifest = join(d, "package.json")
    if (inModules && existsSync(manifest)) {
      const m = JSON.parse(readFileSync(manifest, "utf8"))
      if (typeof m.name === "string") {
        const license = licenseOf(m)
        const byName = found.get(license) ?? new Map()
        const versions = byName.get(m.name) ?? new Set()
        versions.add(String(m.version))
        byName.set(m.name, versions)
        found.set(license, byName)
      }
    }
    for (const e of readdirSync(d, { withFileTypes: true })) if (e.isDirectory()) walk(join(d, e.name))
  }
  walk(dir)
  return Object.fromEntries(
    [...found].map(([license, byName]) => [license, [...byName].map(([name, versions]) => ({ name, versions: [...versions].sort() }))]),
  )
}

/** @param {Record<string, { name: string, versions?: string[] }[]>} byLicense */
function report(byLicense) {
  const { banned, unknown, licenses } = checkLicenses(byLicense)
  if (banned.length) {
    console.error("source-available dependencies (docs/08 D10):\n  " + banned.join("\n  "))
    process.exit(1)
  }
  console.log(`licences ok: ${licenses.join(", ")}`)
  if (unknown.length) console.log(`no licence declared (check by hand):\n  ${unknown.join("\n  ")}`)
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2]
  if (dir) {
    report(licensesUnder(dir))
  } else {
    let input = ""
    process.stdin.on("data", (d) => (input += d))
    process.stdin.on("end", () => report(JSON.parse(input)))
  }
}
