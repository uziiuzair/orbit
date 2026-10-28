import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { assetPath, packageRoot } from "./package-root.ts"

let base: string
const saved = { pkg: process.env.ORBIT_PKG, repo: process.env.ORBIT_REPO }

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "orbit-pkgroot-")))
  delete process.env.ORBIT_PKG
  delete process.env.ORBIT_REPO
})

afterEach(() => {
  rmSync(base, { recursive: true, force: true })
  for (const [k, v] of [["ORBIT_PKG", saved.pkg], ["ORBIT_REPO", saved.repo]] as const) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})

/** An npm install's layout: package.json named @ooozzy/orbit beside dist/cli.js. */
function installed(dir: string, name = "@ooozzy/orbit"): string {
  mkdirSync(join(dir, "dist"), { recursive: true })
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name }))
  writeFileSync(join(dir, "dist", "cli.js"), "")
  return dir
}

/** A pnpm checkout's layout. */
function checkout(dir: string): string {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "pnpm-workspace.yaml"), "packages: []\n")
  return dir
}

describe("packageRoot", () => {
  it("finds an installed package from a nested path", () => {
    const root = installed(join(base, "lib", "node_modules", "@ooozzy", "orbit"))
    expect(packageRoot(join(root, "dist", "web", ".next", "server", "chunks", "x.js"))).toEqual({ root, kind: "installed" })
  })

  it("skips a package.json with another name or without dist/cli.js", () => {
    const root = installed(join(base, "pkg"))
    installed(join(root, "inner"), "@orbit/web")
    mkdirSync(join(root, "standalone"))
    writeFileSync(join(root, "standalone", "package.json"), JSON.stringify({ name: "@ooozzy/orbit" }))
    expect(packageRoot(join(root, "inner", "standalone", "x"))).toEqual({ root, kind: "installed" })
    expect(packageRoot(join(root, "standalone", "server.js"))).toEqual({ root, kind: "installed" })
  })

  it("lets ORBIT_PKG win over what the walk would find", () => {
    const repo = checkout(join(base, "repo"))
    const pkg = installed(join(base, "pkg"))
    process.env.ORBIT_PKG = pkg
    expect(packageRoot(join(repo, "packages", "x.ts"))).toEqual({ root: pkg, kind: "installed" })
  })

  it("falls through to discovery when ORBIT_PKG has no dist/cli.js", () => {
    const repo = checkout(join(base, "repo"))
    process.env.ORBIT_PKG = join(base, "stale")
    expect(packageRoot(join(repo, "packages", "x.ts"))).toEqual({ root: repo, kind: "checkout" })
  })

  it("follows npm's bin symlink from argv[1] when `from` is omitted", () => {
    const root = installed(join(base, "prefix", "lib", "node_modules", "@ooozzy", "orbit"))
    mkdirSync(join(base, "prefix", "bin"))
    const link = join(base, "prefix", "bin", "orbit")
    symlinkSync("../lib/node_modules/@ooozzy/orbit/dist/cli.js", link)
    const argv1 = process.argv[1]
    process.argv[1] = link
    try {
      expect(packageRoot()).toEqual({ root, kind: "installed" })
    } finally {
      process.argv[1] = argv1!
    }
  })

  it("finds a checkout by pnpm-workspace.yaml", () => {
    const repo = checkout(join(base, "repo"))
    expect(packageRoot(join(repo, "apps", "web", ".next", "server", "chunks", "x.js"))).toEqual({ root: repo, kind: "checkout" })
  })

  it("treats a checkout with a built dist/cli.js as a checkout", () => {
    const repo = checkout(installed(join(base, "repo")))
    expect(packageRoot(join(repo, "packages", "x.ts"))).toEqual({ root: repo, kind: "checkout" })
  })

  it("lets ORBIT_REPO name the checkout", () => {
    const repo = checkout(join(base, "repo"))
    process.env.ORBIT_REPO = repo
    expect(packageRoot(join(base, "elsewhere"))).toEqual({ root: repo, kind: "checkout" })
  })

  it("throws the reinstall message when neither layout is found", () => {
    expect(() => packageRoot(join(base, "nothing", "here"))).toThrow(
      new Error("Orbit could not find its own files. Reinstall with npm i -g @ooozzy/orbit."),
    )
  })
})

describe("assetPath", () => {
  it("points into dist/ for an installed package", () => {
    const root = installed(join(base, "pkg"))
    process.env.ORBIT_PKG = root
    expect(assetPath("migrations")).toBe(join(root, "dist", "migrations"))
    expect(assetPath("sandbox.sb")).toBe(join(root, "dist", "sandbox.sb"))
    expect(assetPath("web")).toBe(join(root, "dist", "web"))
  })

  it("points at the sources in a checkout", () => {
    const repo = checkout(join(base, "repo"))
    process.env.ORBIT_REPO = repo
    expect(assetPath("migrations")).toBe(join(repo, "packages", "db", "migrations"))
    expect(assetPath("sandbox.sb")).toBe(join(repo, "packages", "proxy", "src", "sandbox.sb"))
    expect(assetPath("web")).toBe(join(repo, "apps", "web"))
  })
})
