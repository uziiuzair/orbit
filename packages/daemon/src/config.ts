import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { orbitHome } from "@orbit/db"

/** `~/.orbit/config.json` (docs/06). Secrets never live here. */
export const Config = z.object({
  port: z.number().int().default(7331),
  schedule: z
    .object({ nightly: z.string().default("0 5 * * *"), light: z.string().nullable().default(null) })
    .default({ nightly: "0 5 * * *", light: null }),
  provider: z
    .object({
      default: z.enum(["claude-cli", "codex-cli", "anthropic", "openai"]).default("claude-cli"),
      tasks: z.record(z.string(), z.string()).default({}),
      models: z.record(z.string(), z.string()).default({}),
    })
    .default({ default: "claude-cli", tasks: {}, models: {} }),
  vault: z.string().nullable().default(null),
  ooozzyRoot: z.string().default("~/ooozzy"),
  hooks: z
    .object({ claudeCode: z.boolean().default(true), codex: z.boolean().default(false), cursor: z.boolean().default(false) })
    .default({ claudeCode: true, codex: false, cursor: false }),
  privacy: z
    .object({ sendBodies: z.boolean().default(false), maxSnippetChars: z.number().int().default(200) })
    .default({ sendBodies: false, maxSnippetChars: 200 }),
})

export type Config = z.infer<typeof Config>

export function configPath(): string {
  return join(orbitHome(), "config.json")
}

export function loadConfig(): Config {
  const p = configPath()
  return Config.parse(existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : {})
}

export function writeDefaultConfig(overrides: Partial<Config> = {}): Config {
  const c = Config.parse(overrides)
  writeFileSync(configPath(), JSON.stringify(c, null, 2) + "\n")
  return c
}
