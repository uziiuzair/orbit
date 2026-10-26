import { existsSync } from "node:fs"
import {
  dbPath,
  openReadonly,
  orbitData,
  type OrbitData,
  type OrbitVenture,
} from "@orbit/db"
import { computeLanes, repoFolders, type LaneGraph } from "@orbit/collectors"
import { loadVentures, unclaimedRepos, venturesPath, type VentureConfig } from "@orbit/attribute"
import { loadConfig } from "@orbit/daemon/config"

/**
 * The UI's reads. The database is opened read-only and never migrated here;
 * the only writes the server makes go through the pipeline stages (lib/live.ts
 * and app/ventures/actions.ts), the same code `orbit run` uses. A missing
 * database or ventures.yml is a state to explain, not an error to throw.
 */

function ventures(): VentureConfig[] | null {
  return existsSync(venturesPath()) ? loadVentures() : null
}

function withDb<T>(fn: (db: ReturnType<typeof openReadonly>) => T): T | null {
  const file = dbPath()
  if (!existsSync(file)) return null
  const db = openReadonly(file)
  try {
    return fn(db)
  } finally {
    db.close()
  }
}

/** The orbit, limited to the ventures marked tracked in ventures.yml. */
export function readOrbit(): OrbitData | null {
  const data = withDb((db) => orbitData(db))
  const v = ventures()
  if (!data || !v) return data
  const tracked = new Set(v.filter((x) => x.track).map((x) => x.id))
  return {
    ...data,
    ventures: data.ventures.filter((x) => tracked.has(x.id)),
    edges: data.edges.filter((e) => tracked.has(e.a) && tracked.has(e.b)),
  }
}

export interface VenturePage {
  venture: OrbitVenture
  config: VentureConfig | null
  graph: LaneGraph
  /** The agent's briefing; always null until the agent exists (Task 18). */
  brief: null
}

/**
 * Everything the venture page shows. The lane graph is read from git on each
 * request rather than stored: it is a handful of read-only git calls per repo,
 * and a stored copy would lag the worktrees the founder is committing in. A
 * venture with no folders, or folders with no repo, gets an empty graph.
 */
export function readVenturePage(id: string): VenturePage | null {
  const venture = withDb((db) => orbitData(db, { recentPerVenture: 0 }).ventures.find((v) => v.id === id) ?? null)
  if (!venture) return null
  const config = ventures()?.find((v) => v.id === id) ?? null
  const graph = computeLanes(config ? repoFolders(config.folders) : [], new Date())
  return { venture, config, graph, brief: null }
}

export interface ProjectsView {
  now: string
  root: string
  ventures: Array<VentureConfig & { last_ts: string | null; events_90d: number }>
  unclaimed: string[]
}

export function readProjects(): ProjectsView | null {
  const v = ventures()
  if (!v) return null
  const root = loadConfig().ooozzyRoot
  const stats = new Map(withDb((db) => orbitData(db, { recentPerVenture: 0 }).ventures)?.map((x) => [x.id, x]) ?? [])
  return {
    now: new Date().toISOString(),
    root,
    ventures: v.map((x) => ({
      ...x,
      last_ts: stats.get(x.id)?.last_ts ?? null,
      events_90d: stats.get(x.id)?.events_90d ?? 0,
    })),
    unclaimed: unclaimedRepos(root, v),
  }
}
