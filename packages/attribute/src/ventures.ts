import { readFileSync } from "node:fs"
import { join } from "node:path"
import { parse } from "yaml"
import { z } from "zod"
import { expandHome, orbitHome } from "@orbit/db"

/** `~/.orbit/ventures.yml`, the source of truth for venture ids and attribution rules (docs/04). */
const Venture = z.object({
  name: z.string().optional(),
  status: z.enum(["active", "paused", "sunset"]).default("active"),
  /** Whether the orbit tracks it: collected, drawn, and counted. Off keeps the venture's rules and history. */
  track: z.boolean().default(true),
  url: z.string().optional(),
  folders: z.array(z.string()).default([]),
  repos: z.array(z.string()).default([]),
  domains: z.array(z.string()).default([]),
  aliases: z.array(z.string()).default([]),
  calendar_prefixes: z.array(z.string()).default([]),
  /** Google Analytics 4 property ids (`properties/123` or bare `123`) whose traffic belongs to this venture. */
  ga_properties: z.array(z.string()).default([]),
})

export const VenturesFile = z.object({
  ventures: z.record(z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "venture ids are lowercase slugs"), Venture),
  defaults: z
    .object({
      personal_domains: z.array(z.string()).default([]),
      llm_threshold: z.number().min(0).max(1).default(0.7),
    })
    .default({ personal_domains: [], llm_threshold: 0.7 }),
})

export type VenturesFile = z.infer<typeof VenturesFile>
export type VentureConfig = z.infer<typeof Venture> & { id: string; name: string }

/** Ids the ladder may assign that are not ventures. */
export const RESERVED_IDS = new Set(["personal", "unknown"])

export function venturesPath(): string {
  return join(orbitHome(), "ventures.yml")
}

export function parseVentures(text: string): VentureConfig[] {
  // A file with nothing but comments (what `orbit init` writes without a projects root) has
  // no ventures yet. Anything else must say `ventures:`, so a typo'd key or a truncated
  // file is reported rather than read as an empty orbit.
  const raw: unknown = parse(text) ?? { ventures: {} }
  if (raw !== null && typeof raw === "object" && "ventures" in raw && raw.ventures === null) {
    throw new Error("the `ventures:` line has nothing under it; list a venture under it, or write `ventures: {}`")
  }
  const file = VenturesFile.parse(raw)
  return Object.entries(file.ventures).map(([id, v]) => {
    if (RESERVED_IDS.has(id)) throw new Error(`ventures.yml: "${id}" is reserved`)
    return { ...v, id, name: v.name ?? titleCase(id) }
  })
}

export function loadVentures(path: string = venturesPath()): VentureConfig[] {
  return parseVentures(readFileSync(path, "utf8"))
}

export function titleCase(slug: string): string {
  return slug
    .split("-")
    .map((w) => (w ? w[0]!.toUpperCase() + w.slice(1) : w))
    .join(" ")
}

/**
 * Folder glob to a matcher over absolute paths. `*` matches within one path
 * segment, which is all ventures.yml uses (`~/ooozzy/arlo*`). A match also
 * covers everything beneath the folder, so a worktree or a file inside the
 * repo attributes to the same venture.
 */
export function globMatcher(glob: string): (absPath: string) => boolean {
  const abs = expandHome(glob).replace(/\/+$/, "")
  const re = new RegExp(
    "^" + abs.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*") + "(?:/.*)?$"
  )
  return (p) => re.test(p.replace(/\/+$/, ""))
}
