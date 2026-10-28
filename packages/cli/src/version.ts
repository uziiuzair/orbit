import { readFileSync } from "node:fs"
import { join } from "node:path"
import { packageRoot } from "@orbit/db"

// Set by scripts/build-dist.mjs (esbuild `define`) in the published bundle; absent in a checkout.
declare const __ORBIT_VERSION__: string | undefined

/** The package version: baked into the bundle, or read from package.json in a checkout. */
export function cliVersion(): string {
  if (typeof __ORBIT_VERSION__ === "string") return __ORBIT_VERSION__
  const { version } = JSON.parse(readFileSync(join(packageRoot().root, "package.json"), "utf8")) as { version: string }
  return version
}
