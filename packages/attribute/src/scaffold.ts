import { stringify } from "yaml"
import { titleCase } from "./ventures.ts"

export interface FolderEntry {
  name: string
  isRepo: boolean
}

/**
 * First-guess ventures.yml from the folder names under ~/ooozzy. A folder
 * joins another when its name extends it with a hyphen (`arlo-desktop` joins
 * `arlo`), which is how the founder already names sibling repos. Folders that
 * are not git repos, or whose names are not slugs, are listed as skipped so
 * the founder can see what was left out. The founder edits the result; this
 * is a starting point, not a rule.
 */
export function scaffoldVentures(root: string, entries: FolderEntry[]): string {
  const slug = /^[a-z0-9][a-z0-9-]*$/
  const repos = entries.filter((e) => e.isRepo && slug.test(e.name)).map((e) => e.name).sort()
  const skipped = entries.filter((e) => !repos.includes(e.name)).map((e) => e.name).sort()

  const groups = new Map<string, string[]>()
  for (const name of repos) {
    const parent = repos
      .filter((r) => r !== name && name.startsWith(r + "-"))
      .sort((a, b) => a.length - b.length)[0]
    const key = parent ?? name
    groups.set(key, [...(groups.get(key) ?? []), name])
  }

  const base = root.replace(/\/+$/, "")
  const ventures: Record<string, { name: string; folders: string[] }> = {}
  for (const [id, members] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
    ventures[id] = {
      name: titleCase(id),
      folders: members.length > 1 ? [`${base}/${id}*`] : [`${base}/${id}`],
    }
  }

  const header = [
    "# Orbit ventures. Source of truth for venture ids and attribution rules.",
    "# Scaffolded by `orbit init` from folder names; edit freely. See docs/04.",
    "# Per venture: name, status (active|paused|sunset), url, folders, repos,",
    "# domains, aliases, calendar_prefixes.",
    ...(skipped.length ? [`# Skipped (not a git repo or not a slug): ${skipped.join(", ")}`] : []),
    "",
  ].join("\n")

  return (
    header +
    stringify({ ventures, defaults: { personal_domains: ["gmail.com"], llm_threshold: 0.7 } })
  )
}
