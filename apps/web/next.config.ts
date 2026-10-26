import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import type { NextConfig } from "next"

const here = dirname(fileURLToPath(import.meta.url))

const config: NextConfig = {
  // Ships inside the npm package (docs/06).
  output: "standalone",
  outputFileTracingRoot: join(here, "..", ".."),
  transpilePackages: ["@orbit/db"],
  serverExternalPackages: ["better-sqlite3"],
  poweredByHeader: false,
}

export default config
