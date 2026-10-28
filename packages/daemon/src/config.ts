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
  /** Where `orbit init` and the Ventures page look for git repos to suggest. Null: none, add folders one by one. */
  projectsRoot: z.string().nullable().default(null),
  /** The old name for projectsRoot. Still read so an existing install keeps its suggestions; never written. */
  ooozzyRoot: z.string().optional(),
  hooks: z
    .object({ claudeCode: z.boolean().default(true), codex: z.boolean().default(false), cursor: z.boolean().default(false) })
    .default({ claudeCode: true, codex: false, cursor: false }),
  privacy: z
    .object({ sendBodies: z.boolean().default(false), maxSnippetChars: z.number().int().default(200) })
    .default({ sendBodies: false, maxSnippetChars: 200 }),
  // The briefing run. maxTurns is told to the model in its prompt (the CLI has no turn
  // flag); timeoutMs and maxBudgetUsd are enforced by the adapter.
  agent: z
    .object({
      maxTurns: z.number().int().positive().default(40),
      timeoutMs: z.number().int().positive().default(600_000),
      maxBudgetUsd: z.number().positive().nullable().default(null),
    })
    .default({ maxTurns: 40, timeoutMs: 600_000, maxBudgetUsd: null }),
  // Where Fix opens its Claude Code session: auto tries Conduit, then Terminal, then a command to copy.
  fix: z
    .object({ open: z.enum(["auto", "conduit", "terminal", "copy"]).default("auto") })
    .default({ open: "auto" }),
})

export type Config = z.infer<typeof Config>

/** The folder to suggest repos from: projectsRoot, else the older ooozzyRoot, else none. */
export function projectsRoot(config: Config): string | null {
  return config.projectsRoot ?? config.ooozzyRoot ?? null
}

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
