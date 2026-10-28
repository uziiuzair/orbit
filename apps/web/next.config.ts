import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import type { NextConfig } from "next"

const here = dirname(fileURLToPath(import.meta.url))

const config: NextConfig = {
  // Ships inside the npm package (docs/06).
  output: "standalone",
  outputFileTracingRoot: join(here, "..", ".."),
  transpilePackages: ["@orbit/agent", "@orbit/llm", "@orbit/db", "@orbit/attribute", "@orbit/collectors", "@orbit/daemon"],
  serverExternalPackages: ["better-sqlite3"],
  // One tarball for every platform ships no sharp binary, so Next must never load it.
  images: { unoptimized: true },
  poweredByHeader: false,
  devIndicators: false,
}

export default config
