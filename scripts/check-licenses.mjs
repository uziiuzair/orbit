// D10: fail if any production dependency carries a source-available licence.
//   node scripts/check-licenses.mjs           reads `pnpm -r licenses list --prod --json` on stdin
//   node scripts/check-licenses.mjs <dir>     reads every package installed under <dir>
//                                             (the pack check points it at the installed tarball)
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"

const BANNED = /^(Elastic|BUSL|BSL|FSL|PolyForm|SSPL|Commons-Clause)/i

/** @param {Record<string, { name: string, versions?: string[] }[]>} byLicense */
function report(byLicense) {
  const bad = Object.entries(byLicense)
    .filter(([license]) => BANNED.test(license))
    .flatMap(([license, pkgs]) => pkgs.map((p) => `${p.name}@${p.versions?.join(",")} (${license})`))
  if (bad.length) {
    console.error("source-available dependencies (docs/08 D10):\n  " + bad.join("\n  "))
    process.exit(1)
  }
  console.log(`licences ok: ${Object.keys(byLicense).join(", ")}`)
}

/** The manifest's licence, in any of the shapes npm has accepted over the years. */
function licenseOf(manifest) {
  const l = manifest.license ?? manifest.licenses
  if (typeof l === "string") return l
  if (Array.isArray(l)) return l.map((x) => (typeof x === "string" ? x : x?.type)).filter(Boolean).join(" OR ") || "UNKNOWN"
  if (l && typeof l === "object" && typeof l.type === "string") return l.type
  return "UNKNOWN"
}

/**
 * Every package folder under `dir`: any folder inside a node_modules (or a scope inside
 * one) whose package.json has a name. Symlinks are skipped; npm installs none here.
 * @param {string} dir
 * @returns {Record<string, { name: string, versions: string[] }[]>}
 */
function licensesUnder(dir) {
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
    [...found].map(([license, byName]) => [license, [...byName].map(([name, versions]) => ({ name, versions: [...versions] }))]),
  )
}

const dir = process.argv[2]
if (dir) {
  report(licensesUnder(dir))
} else {
  let input = ""
  process.stdin.on("data", (d) => (input += d))
  process.stdin.on("end", () => report(JSON.parse(input)))
}
