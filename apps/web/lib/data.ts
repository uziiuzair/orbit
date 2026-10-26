import { existsSync } from "node:fs"
import {
  dbPath,
  openReadonly,
  orbitData,
  ventureTimeline,
  type OrbitData,
  type OrbitVenture,
  type TimelineEvent,
} from "@orbit/db"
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

export interface VentureDetail {
  now: string
  venture: OrbitVenture
  config: VentureConfig | null
  timeline: TimelineEvent[]
}

export function readVenture(id: string): VentureDetail | null {
  return withDb((db) => {
    const data = orbitData(db, { recentPerVenture: 0 })
    const venture = data.ventures.find((v) => v.id === id)
    if (!venture) return null
    return {
      now: data.now,
      venture,
      config: ventures()?.find((v) => v.id === id) ?? null,
      timeline: ventureTimeline(db, id),
    }
  })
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
