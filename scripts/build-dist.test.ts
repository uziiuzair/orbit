import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { bundledPackageDirs, NEUTRAL_ROOT, planDist, renderNotices, scrubRoot, standalonePackages } from "./build-dist.mjs"

const root = "/r"
const standalone = "/r/apps/web/.next/standalone"
const pnpmDir = (id: string, name: string) => `${standalone}/node_modules/.pnpm/${id}/node_modules/${name}`
const packages = [
  { name: "next", version: "15.5.28", dir: pnpmDir("next@15.5.28", "next") },
  { name: "@swc/helpers", version: "0.5.15", dir: pnpmDir("@swc+helpers@0.5.15", "@swc/helpers") },
  { name: "better-sqlite3", version: "13.0.3", dir: pnpmDir("better-sqlite3@13.0.3", "better-sqlite3") },
  { name: "sharp", version: "0.35.5", dir: pnpmDir("sharp@0.35.5", "sharp") },
  { name: "@img/sharp-darwin-arm64", version: "0.35.5", dir: pnpmDir("@img+sharp-darwin-arm64@0.35.5", "@img/sharp-darwin-arm64") },
  { name: "@img/colour", version: "1.1.0", dir: pnpmDir("@img+colour@1.1.0", "@img/colour") },
  { name: "typescript", version: "5.9.3", dir: pnpmDir("typescript@5.9.3", "typescript") },
]

describe("planDist", () => {
  const plan = planDist({ root, standalone, appDir: "apps/web", packages, hasPublic: true })
  const copyTo = (to: string) => plan.copies.find((c) => c.to === to)

  it("puts the bin at dist/cli.js", () => {
    expect(plan.bin).toBe("dist/cli.js")
  })

  it("copies the migrations and the sandbox profile", () => {
    expect(copyTo("/r/dist/migrations")?.from).toBe("/r/packages/db/migrations")
    expect(copyTo("/r/dist/sandbox.sb")?.from).toBe("/r/packages/proxy/src/sandbox.sb")
  })

  it("makes dist/web the standalone app folder, without its pnpm node_modules", () => {
    expect(copyTo("/r/dist/web")).toEqual({ from: `${standalone}/apps/web`, to: "/r/dist/web", skip: ["node_modules", "package.json"] })
  })

  it("writes a stripped manifest for the server instead of the workspace one", () => {
    expect(plan.manifest.path).toBe("/r/dist/web/package.json")
    expect(JSON.parse(plan.manifest.content)).toEqual({ name: "orbit-web", private: true, type: "module" })
  })

  it("copies static and public beside server.js", () => {
    expect(copyTo("/r/dist/web/.next/static")?.from).toBe("/r/apps/web/.next/static")
    expect(copyTo("/r/dist/web/public")?.from).toBe("/r/apps/web/public")
    expect(planDist({ root, standalone, appDir: "apps/web", packages, hasPublic: false }).copies.some((c) => c.to.endsWith("/public"))).toBe(false)
  })

  it("flattens the standalone packages into dist/web/node_modules", () => {
    expect(copyTo("/r/dist/web/node_modules/next")?.from).toBe(packages[0]!.dir)
    expect(copyTo("/r/dist/web/node_modules/@swc/helpers")?.from).toBe(packages[1]!.dir)
  })

  it("prunes better-sqlite3 so the server resolves the package's own install", () => {
    expect(plan.copies.some((c) => c.to.includes("better-sqlite3") || c.from.includes("better-sqlite3"))).toBe(false)
    expect(plan.prune).toContainEqual({ under: "/r/dist/web", name: "better-sqlite3" })
  })

  it("ships no sharp, no @img binaries and no typescript", () => {
    const shipped = plan.copies.map((c) => `${c.from} ${c.to}`).join("\n")
    expect(shipped).not.toMatch(/sharp|@img|typescript/)
    for (const name of ["sharp", "@img", "typescript"]) expect(plan.prune).toContainEqual({ under: "/r/dist/web", name })
  })

  it("refuses two versions of one package rather than pick one", () => {
    const clash = [...packages, { name: "next", version: "15.0.0", dir: pnpmDir("next@15.0.0", "next") }]
    expect(() => planDist({ root, standalone, appDir: "apps/web", packages: clash, hasPublic: false })).toThrow(/next/)
  })

  it("copies one version once even when pnpm keeps it under two peer sets", () => {
    const twice = [...packages, { name: "next", version: "15.5.28", dir: pnpmDir("next@15.5.28_react@19", "next") }]
    const nexts = planDist({ root, standalone, appDir: "apps/web", packages: twice, hasPublic: false }).copies.filter((c) => c.to.endsWith("/node_modules/next"))
    expect(nexts).toHaveLength(1)
  })
})

describe("standalonePackages", () => {
  let base: string
  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "orbit-dist-")))
  })
  afterEach(() => rmSync(base, { recursive: true, force: true }))

  const pkg = (dir: string, name: string, version: string) => {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version }))
  }

  it("lists each real package in .pnpm and skips pnpm's sibling symlinks", () => {
    const store = join(base, "node_modules", ".pnpm")
    pkg(join(store, "react@19.3.1", "node_modules", "react"), "react", "19.3.1")
    pkg(join(store, "@swc+helpers@0.5.15", "node_modules", "@swc", "helpers"), "@swc/helpers", "0.5.15")
    mkdirSync(join(store, "react-dom@19.3.1", "node_modules"), { recursive: true })
    pkg(join(store, "react-dom@19.3.1", "node_modules", "react-dom"), "react-dom", "19.3.1")
    symlinkSync(join(store, "react@19.3.1", "node_modules", "react"), join(store, "react-dom@19.3.1", "node_modules", "react"))
    const found = standalonePackages(base).map((p) => `${p.name}@${p.version}`).sort()
    expect(found).toEqual(["@swc/helpers@0.5.15", "react-dom@19.3.1", "react@19.3.1"])
  })
})

describe("bundledPackageDirs", () => {
  it("names each npm package once, scoped ones whole, and skips workspace sources", () => {
    const inputs = [
      "packages/cli/src/cli.ts",
      "node_modules/.pnpm/commander@14.0.0/node_modules/commander/lib/command.js",
      "node_modules/.pnpm/commander@14.0.0/node_modules/commander/index.js",
      "node_modules/.pnpm/@modelcontextprotocol+sdk@1.20.0/node_modules/@modelcontextprotocol/sdk/dist/esm/server/stdio.js",
      "node_modules/.pnpm/a@1.0.0/node_modules/a/node_modules/b/index.js",
    ]
    expect(bundledPackageDirs(inputs)).toEqual([
      "node_modules/.pnpm/commander@14.0.0/node_modules/commander",
      "node_modules/.pnpm/@modelcontextprotocol+sdk@1.20.0/node_modules/@modelcontextprotocol/sdk",
      "node_modules/.pnpm/a@1.0.0/node_modules/a/node_modules/b",
    ])
  })
})

describe("renderNotices", () => {
  it("lists each package sorted, with its licence and text", () => {
    const text = renderNotices([
      { name: "zod", version: "4.0.0", license: "MIT", text: "MIT License\n\nCopyright (c) Colin McDonnell\n" },
      { name: "commander", version: "14.0.0", license: "MIT", text: null },
    ])
    expect(text.indexOf("commander@14.0.0")).toBeLessThan(text.indexOf("zod@4.0.0"))
    expect(text).toContain("License: MIT\n\nMIT License\n\nCopyright (c) Colin McDonnell\n")
    expect(text).toContain("(no licence file in the package; licence from its package.json)")
  })
})

describe("scrubRoot", () => {
  const repo = "/Users/someone/ooozzy/orbit"

  it("rewrites every copy of the repo root, in paths and JSON alike", () => {
    const text = `a.exports=d("${repo}/apps/web/app/page.tsx");{"outputFileTracingRoot":"${repo}","k":"${repo}/node_modules/x.js"}`
    const out = scrubRoot(text, repo)
    expect(out).not.toContain("/Users/someone")
    expect(out).toBe(`a.exports=d("${NEUTRAL_ROOT}/apps/web/app/page.tsx");{"outputFileTracingRoot":"${NEUTRAL_ROOT}","k":"${NEUTRAL_ROOT}/node_modules/x.js"}`)
  })

  it("keeps the module ids consistent: the same path maps to the same string in every file", () => {
    const id = `${repo}/node_modules/.pnpm/next@15/node_modules/next/dist/client/components/error.js`
    expect(scrubRoot(`d("${id}")`, repo).slice(3, -2)).toBe(scrubRoot(`{"${id}":1}`, repo).slice(2, -4))
  })

  it("leaves a sibling path that only starts with the root's characters", () => {
    expect(scrubRoot(`${repo}-old/x ${repo}.bak`, repo)).toBe(`${repo}-old/x ${repo}.bak`)
  })

  it("escapes regex characters in the root", () => {
    expect(scrubRoot("/tmp/a+b (1)/x", "/tmp/a+b (1)")).toBe(`${NEUTRAL_ROOT}/x`)
  })
})
