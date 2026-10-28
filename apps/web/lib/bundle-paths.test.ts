import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"
import { describe, expect, it } from "vitest"
import { repoRoot } from "@orbit/agent"

/**
 * The workspace packages are transpiled into the Next server bundle (transpilePackages).
 * Webpack turns `new URL("./x", import.meta.url)` into an asset import built with its own
 * URL class (`new __webpack_require__.U(...)`), which is not a node URL: fileURLToPath and
 * node:fs reject it with "The "path" argument must be of type string or an instance of
 * URL. Received an instance of URL". In @orbit/proxy that ran at module load, so every
 * agent run the server started failed before it began. A bare `import.meta.url` is
 * inlined as a file:// string and is fine; the two-argument URL form is not.
 */
describe("server-bundled packages", () => {
  it("never build a URL relative to import.meta.url", () => {
    const root = repoRoot()
    const offenders: string[] = []
    const walk = (dir: string): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.name === "node_modules" || e.name === ".next") continue
        const p = join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) {
          readFileSync(p, "utf8").split("\n").forEach((line, i) => {
            if (/new URL\([^)]*import\.meta\.url/.test(line)) offenders.push(`${relative(root, p)}:${i + 1}`)
          })
        }
      }
    }
    walk(join(root, "packages"))
    walk(join(root, "apps", "web"))
    expect(offenders).toEqual([])
  })
})
