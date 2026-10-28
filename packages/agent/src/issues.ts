import { basename, resolve, sep } from "node:path"
import { factsIssueId, isFactsRepeat, type WaitingItem } from "@orbit/collectors"
import type { IssueInput } from "@orbit/db"
import type { ValidBriefing } from "./schema.ts"

/**
 * What a briefing or a page load hands to recordIssues. Code builds every field:
 * a facts item's id from its venture and key, an agent item's repo from the
 * reads it cites. The model contributes only words and an issue id the
 * validator has already checked.
 */

type Observations = Map<string, { tool: string; input: string }>

/** Git's facts as issue inputs, ids scoped to the venture. */
export function factsIssueInputs(ventureId: string, facts: WaitingItem[]): IssueInput[] {
  return facts.map((f) => ({
    id: factsIssueId(ventureId, f.key),
    origin: "facts",
    kind: f.kind,
    title: f.title,
    context: f.context,
    repo: f.repo ?? null,
    sources: f.sources,
  }))
}

/**
 * A briefing's waiting items as issue inputs. An agent item that repeats a facts
 * item is left out, as the page leaves it out; `agentIndex[k]` is the
 * waiting_on_you index of `agent[k]`, so the caller can write ids back.
 */
export function briefingIssueInputs(
  ventureId: string,
  facts: WaitingItem[],
  agent: ValidBriefing["waiting_on_you"],
  obs: Observations,
  folders: string[],
): { facts: IssueInput[]; agent: IssueInput[]; agentIndex: number[] } {
  const inputs: IssueInput[] = []
  const agentIndex: number[] = []
  agent.forEach((a, i) => {
    if (isFactsRepeat(facts, a)) return
    agentIndex.push(i)
    inputs.push({
      id: a.issue_id,
      origin: "agent",
      kind: a.kind,
      title: a.title,
      context: a.context,
      repo: inferRepo(a.sources, obs, folders),
      sources: a.sources,
    })
  })
  return { facts: factsIssueInputs(ventureId, facts), agent: inputs, agentIndex }
}

/**
 * The repo an item is about, read off the commands and files it cites: each
 * exec's cwd and each read_file's path is matched to the folder it lies under
 * (longest prefix). Defaults follow the tools server: an exec without a cwd ran
 * in the first folder, and a relative path resolves against it. Exactly one
 * distinct folder gives its name; none or several give null.
 */
export function inferRepo(sources: { observation_id: string }[], obs: Observations, folders: string[]): string | null {
  const first = folders[0]
  if (first === undefined) return null
  const found = new Set<string>()
  for (const s of sources) {
    const o = obs.get(s.observation_id)
    if (!o || (o.tool !== "exec" && o.tool !== "read_file")) continue
    const input = inputOf(o.input)
    const raw = o.tool === "exec" ? input.cwd : input.path
    const given = typeof raw === "string" && raw !== "" ? raw : null
    if (given === null && o.tool === "read_file") continue
    const abs = given === null ? resolve(first) : resolve(first, given) // resolve keeps an absolute path as it is
    const folder = folderOf(abs, folders)
    if (folder !== null) found.add(folder)
  }
  return found.size === 1 ? basename([...found][0]!) : null
}

function inputOf(text: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(text)
    return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** The folder `abs` lies under, the longest when folders nest. */
function folderOf(abs: string, folders: string[]): string | null {
  let best: string | null = null
  for (const f of folders) {
    const root = resolve(f)
    if ((abs === root || abs.startsWith(root + sep)) && (best === null || root.length > best.length)) best = root
  }
  return best
}
