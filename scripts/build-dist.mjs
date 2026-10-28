// Assembles dist/ for the npm package (docs/06): the bundled CLI, the migrations, the
// sandbox profile and the Next standalone server. `prepack` runs it.
//
// Installed layout (what @orbit/db's assetPath expects):
//   dist/cli.js        the CLI, one ESM file; better-sqlite3 stays external
//   dist/migrations/   packages/db/migrations
//   dist/sandbox.sb    packages/proxy/src/sandbox.sb
//   dist/web/          the standalone app folder: server.js, .next/, .next/static, public/
//   dist/web/node_modules/  the standalone tree's packages, flattened, no symlinks
//   dist/THIRD_PARTY_NOTICES  name, version, licence and licence text of each package
//                             bundled into dist/cli.js (dist/web/node_modules keeps its own)
//
// Next writes the builder's absolute repo path into server.js, its manifests and chunks
// (module ids, error messages, outputFileTracingRoot). Every copy of it in dist/ is
// rewritten to NEUTRAL_ROOT, the same string everywhere so the ids still match; the
// pack check fails if any shipped file still holds the repo root or the home folder.
//
// pnpm's standalone output links each package from node_modules/.pnpm; npm pack drops
// symlinks, so the packages are copied flat into dist/web/node_modules instead.
// One tarball serves every platform, so no native binary ships: better-sqlite3 is left
// out (the server resolves it up the tree to the package's own dependency, which npm
// builds for the user's platform), and so are sharp and its @img/* binaries (Next loads
// them only for image optimisation, which next.config.ts turns off). typescript is left
// out too: Next only needs it to check the setup at build and dev time.

import { execFileSync } from "node:child_process"
import { chmodSync, cpSync, existsSync, lstatSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const NATIVE = "better-sqlite3"
/** What the builder's repo root becomes inside dist/. It exists nowhere; nothing resolves it. */
export const NEUTRAL_ROOT = "/orbit-build"
/** Packages the standalone trace pulls in that dist/web must not ship. */
const LEFT_OUT = [NATIVE, "sharp", "typescript", "@img"]
const leftOut = (name) => LEFT_OUT.includes(name) || LEFT_OUT.some((s) => s.startsWith("@") && name.startsWith(`${s}/`))

/**
 * The copies and deletions that build dist/, with no file system access.
 * @param {{ root: string, standalone: string, appDir: string, packages: { name: string, version: string, dir: string }[], hasPublic: boolean }} paths
 *   `standalone` is apps/web/.next/standalone, `appDir` the app's folder inside it
 *   (apps/web, because outputFileTracingRoot is the repo root), `packages` what
 *   standalonePackages() found there.
 * @returns {{ bin: string, copies: { from: string, to: string, skip?: string[] }[], prune: { under: string, name: string }[], manifest: { path: string, content: string } }}
 */
export function planDist({ root, standalone, appDir, packages, hasPublic }) {
  const dist = join(root, "dist")
  const web = join(dist, "web")
  const app = join(root, "apps", "web")
  /** @type {{ from: string, to: string, skip?: string[] }[]} */
  const copies = [
    { from: join(root, "packages", "db", "migrations"), to: join(dist, "migrations") },
    { from: join(root, "packages", "proxy", "src", "sandbox.sb"), to: join(dist, "sandbox.sb") },
    // Its package.json is the workspace manifest; a stripped one is written instead.
    { from: join(standalone, appDir), to: web, skip: ["node_modules", "package.json"] },
    { from: join(app, ".next", "static"), to: join(web, ".next", "static") },
  ]
  if (hasPublic) copies.push({ from: join(app, "public"), to: join(web, "public") })

  /** @type {Map<string, string>} */
  const seen = new Map()
  for (const p of packages) {
    if (leftOut(p.name)) continue
    const had = seen.get(p.name)
    if (had === p.version) continue
    // A flat node_modules holds one version per name. If this fires, nest the second
    // version under the package that depends on it (dist/web/node_modules/<dependent>/
    // node_modules/<name>) rather than pick one.
    if (had !== undefined) throw new Error(`the standalone server traces two versions of ${p.name} (${had}, ${p.version}); dist/web/node_modules can hold one`)
    seen.set(p.name, p.version)
    copies.push({ from: p.dir, to: join(web, "node_modules", ...p.name.split("/")) })
  }
  // server.js is ESM; the manifest only has to say so.
  const manifest = { path: join(web, "package.json"), content: JSON.stringify({ name: "orbit-web", private: true, type: "module" }, null, 2) + "\n" }
  return { bin: "dist/cli.js", copies, prune: LEFT_OUT.map((name) => ({ under: web, name })), manifest }
}

/**
 * Every real package folder in a pnpm tree's node_modules/.pnpm. pnpm puts a package at
 * .pnpm/<id>/node_modules/<name> and links its dependencies beside it; the links are skipped.
 * @param {string} tree
 * @returns {{ name: string, version: string, dir: string }[]}
 */
export function standalonePackages(tree) {
  const store = join(tree, "node_modules", ".pnpm")
  if (!existsSync(store)) return []
  const found = []
  for (const id of readdirSync(store)) {
    const modules = join(store, id, "node_modules")
    if (id === "node_modules" || !existsSync(modules)) continue
    for (const entry of readdirSync(modules)) {
      const dirs = entry.startsWith("@") ? readdirSync(join(modules, entry)).map((n) => join(modules, entry, n)) : [join(modules, entry)]
      for (const dir of dirs) {
        if (lstatSync(dir).isSymbolicLink()) continue
        const manifest = join(dir, "package.json")
        if (!existsSync(manifest)) continue
        const { name, version } = JSON.parse(readFileSync(manifest, "utf8"))
        found.push({ name, version, dir })
      }
    }
  }
  return found
}

/** @param {string} dir */
function symlinksUnder(dir) {
  const out = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isSymbolicLink()) out.push(p)
    else if (e.isDirectory()) out.push(...symlinksUnder(p))
  }
  return out
}

/** @param {string} dir @returns {string[]} */
function nativeBinariesUnder(dir) {
  const out = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) out.push(...nativeBinariesUnder(p))
    else if (e.name.endsWith(".node")) out.push(p)
  }
  return out
}

/** @param {string} dir @param {string} name */
function pruneUnder(dir, name) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue
    const p = join(dir, e.name)
    if (e.name === "node_modules" && existsSync(join(p, name))) rmSync(join(p, name), { recursive: true, force: true })
    pruneUnder(p, name)
  }
}

/**
 * Each npm package folder an esbuild metafile's inputs came from, relative to the build's
 * working directory, once. Workspace sources (packages/*) are not packages and are skipped.
 * @param {string[]} inputs metafile input paths, e.g. node_modules/.pnpm/x@1/node_modules/x/index.js
 * @returns {string[]}
 */
export function bundledPackageDirs(inputs) {
  const dirs = new Set()
  for (const input of inputs) {
    const at = input.lastIndexOf("node_modules/")
    if (at === -1) continue
    const rest = input.slice(at + "node_modules/".length).split("/")
    const take = rest[0]?.startsWith("@") ? 2 : 1
    if (rest.length <= take) continue
    dirs.add(input.slice(0, at) + "node_modules/" + rest.slice(0, take).join("/"))
  }
  return [...dirs]
}

/**
 * The THIRD_PARTY_NOTICES text: one section per package, sorted by name, with its licence
 * text when the package ships one.
 * @param {{ name: string, version: string, license: string, text: string | null }[]} pkgs
 */
export function renderNotices(pkgs) {
  const sorted = [...pkgs].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))
  const head = "Orbit's dist/cli.js bundles the packages below. Each is listed with its version, licence and, where the package ships one, its licence text.\n"
  const sections = sorted.map((p) => {
    const body = p.text ? p.text.trimEnd() : "(no licence file in the package; licence from its package.json)"
    return `${"=".repeat(72)}\n${p.name}@${p.version}\nLicense: ${p.license}\n\n${body}\n`
  })
  return [head, ...sections].join("\n")
}

/** @param {string} dir */
function licenceText(dir) {
  const files = readdirSync(dir).filter((n) => /^(licen[cs]e|copying|notice)/i.test(n)).sort()
  if (!files.length) return null
  return files.map((n) => readFileSync(join(dir, n), "utf8").trimEnd()).join("\n\n")
}

/**
 * Every occurrence of `root` in `text` replaced by NEUTRAL_ROOT. A longer path that merely
 * starts with root's characters (root + "-old") is left alone.
 * @param {string} text @param {string} root
 */
export function scrubRoot(text, root) {
  const escaped = root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return text.replace(new RegExp(`${escaped}(?![\\w.-])`, "g"), NEUTRAL_ROOT)
}

/** Rewrite `root` in every text file under `dir`; returns the files changed. @param {string} dir @param {string} root */
function scrubTree(dir, root) {
  const changed = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) {
      changed.push(...scrubTree(p, root))
      continue
    }
    const buf = readFileSync(p)
    if (buf.includes(0) || !buf.includes(root)) continue
    writeFileSync(p, scrubRoot(buf.toString("utf8"), root))
    changed.push(p)
  }
  return changed
}

function gitSha(root) {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim()
  } catch {
    return null
  }
}

async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
  const dist = join(root, "dist")
  rmSync(dist, { recursive: true, force: true })

  execFileSync("pnpm", ["--filter", "@orbit/web", "build"], { cwd: root, stdio: "inherit" })

  const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
  const { build } = await import("esbuild")
  const cli = join(dist, "cli.js")
  const { metafile } = await build({
    entryPoints: [join(root, "packages", "cli", "src", "cli.ts")],
    outfile: cli,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    external: [NATIVE],
    absWorkingDir: root,
    metafile: true,
    // `orbit --version`; a checkout reads package.json instead (packages/cli/src/version.ts).
    define: { __ORBIT_VERSION__: JSON.stringify(version) },
    // Bundled CommonJS dependencies call require(); ESM output has none of its own.
    banner: { js: 'import { createRequire as __orbitCreateRequire } from "node:module";\nconst require = __orbitCreateRequire(import.meta.url);' },
    logLevel: "warning",
  })
  // The source's hashbang runs tsx; the bundle runs on plain node.
  const body = readFileSync(cli, "utf8").replace(/^(#![^\n]*\n)+/, "")
  writeFileSync(cli, `#!/usr/bin/env node\n${body}`)
  chmodSync(cli, 0o755)

  const notices = bundledPackageDirs(Object.keys(metafile.inputs)).map((rel) => {
    const dir = join(root, rel)
    const m = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))
    const license = typeof m.license === "string" ? m.license : (m.license?.type ?? "UNKNOWN")
    return { name: m.name, version: String(m.version), license, text: licenceText(dir) }
  })
  writeFileSync(join(dist, "THIRD_PARTY_NOTICES"), renderNotices(notices))

  const standalone = join(root, "apps", "web", ".next", "standalone")
  const plan = planDist({
    root,
    standalone,
    appDir: join("apps", "web"),
    packages: standalonePackages(standalone),
    hasPublic: existsSync(join(root, "apps", "web", "public")),
  })
  for (const { from, to, skip = [] } of plan.copies) {
    cpSync(from, to, { recursive: true, dereference: true, filter: (src) => !(dirname(src) === from && skip.includes(basename(src))) })
  }
  for (const { under, name } of plan.prune) pruneUnder(under, name)
  writeFileSync(plan.manifest.path, plan.manifest.content)
  // The checkout's daemon runs `next start` when apps/web/.next/BUILD_ID exists; leaving
  // it would switch `pnpm orbit start --foreground` away from `next dev` after a release build.
  rmSync(join(root, "apps", "web", ".next", "BUILD_ID"), { force: true })
  const scrubbed = scrubTree(dist, root)

  const links = symlinksUnder(dist)
  if (links.length) throw new Error(`dist/ must hold no symlinks (npm pack drops them):\n  ${links.join("\n  ")}`)
  const natives = nativeBinariesUnder(dist)
  if (natives.length) throw new Error(`dist/ must hold no native binaries (one tarball serves every platform):\n  ${natives.join("\n  ")}`)
  if (!existsSync(join(dist, "web", "server.js"))) throw new Error("dist/web/server.js is missing")

  writeFileSync(join(dist, "BUILD_INFO.json"), JSON.stringify({ version, sha: gitSha(root), date: new Date().toISOString() }, null, 2) + "\n")
  console.log(`dist/ ready: ${plan.bin}, ${plan.copies.length} copies, ${notices.length} bundled packages in THIRD_PARTY_NOTICES, repo root rewritten in ${scrubbed.length} files`)
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e)
    process.exit(1)
  })
}
