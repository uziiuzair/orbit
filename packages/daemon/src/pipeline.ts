import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { attribute, finishRun, outDir, startRun, syncVentures, unattributedEvents, utcDate, type DB, type EventRow } from "@orbit/db"
import { buildLadder, loadVentures, type VentureConfig } from "@orbit/attribute"
import { collectGa, collectGit, loadToken } from "@orbit/collectors"

/**
 * The nightly stages (docs/01). Each is a function of (DB, config, clock),
 * writes its output to out/<date>/<stage>.json, and records a `run` row.
 * Phase 1 so far: collect (git), attribute (rules ladder) and snapshot (Google Analytics). The rest are
 * accepted and recorded as no-ops so `orbit run all` already has its shape.
 */

export const STAGES = ["collect", "attribute", "snapshot", "select", "narrate", "validate", "render"] as const
export type Stage = (typeof STAGES)[number]

export interface StageResult {
  stage: Stage
  status: "ok" | "partial" | "failed"
  summary: Record<string, unknown>
}

export interface PipelineContext {
  db: DB
  date?: string
  ventures?: VentureConfig[]
  log?: (msg: string, extra?: Record<string, unknown>) => void
}

export async function runStage(stage: Stage, ctx: PipelineContext): Promise<StageResult> {
  const date = ctx.date ?? utcDate()
  const log = ctx.log ?? (() => {})
  const ventures = ctx.ventures ?? loadVentures()
  syncVentures(ctx.db, ventures)
  const run = startRun(ctx.db, stage)
  let result: StageResult
  try {
    result = await execute(stage, { db: ctx.db, date, ventures, log })
  } catch (e) {
    result = { stage, status: "failed", summary: { error: (e as Error).message } }
  }
  const dir = outDir(date)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${stage}.json`), JSON.stringify({ run: run.id, ...result }, null, 2))
  finishRun(ctx.db, run.id, result.status, result.summary)
  log(`stage ${stage} ${result.status}`, result.summary)
  return result
}

/**
 * Re-decide every live path attribution against the current ventures.yml,
 * after the founder moved or split a folder. Only `rule:path` rows are redone:
 * a trailer or a founder correction outranks a folder and must stand. The
 * ladder supersedes rather than deletes, so the old call stays as history.
 * Returns how many events changed venture.
 */
export function reattributeVenture(db: DB, ventures: VentureConfig[]): number {
  const ladder = buildLadder(ventures)
  const live = db
    .prepare(
      `SELECT e.*, ev.venture_id AS current_venture FROM events e
       JOIN event_ventures ev ON ev.event_id = e.event_id AND ev.superseded_by IS NULL
       WHERE ev.method = 'rule:path'`
    )
    .all() as (EventRow & { current_venture: string })[]
  let changed = 0
  db.transaction(() => {
    for (const row of live) {
      const a = ladder.decide(row)
      if (a.venture_id === row.current_venture) continue
      attribute(db, { event_id: row.event_id, ...a })
      changed++
    }
  })()
  return changed
}

/** Sequential on purpose: later stages read what earlier ones wrote. */
export async function runAll(ctx: PipelineContext): Promise<StageResult[]> {
  const results: StageResult[] = []
  for (const s of STAGES) results.push(await runStage(s, ctx))
  return results
}

async function execute(
  stage: Stage,
  ctx: Required<Pick<PipelineContext, "db" | "date" | "ventures" | "log">>
): Promise<StageResult> {
  switch (stage) {
    case "collect": {
      // Untracked ventures keep their rules, so attribution still knows them,
      // but nothing new is collected for them.
      const git = collectGit({ ...ctx, ventures: ctx.ventures.filter((v) => v.track) })
      return { stage, status: git.status, summary: { git } }
    }
    case "attribute": {
      const ladder = buildLadder(ctx.ventures)
      const counts: Record<string, number> = {}
      const pending = unattributedEvents(ctx.db)
      ctx.db.transaction(() => {
        for (const e of pending) {
          const a = ladder.decide(e)
          attribute(ctx.db, { event_id: e.event_id, ...a })
          counts[a.venture_id] = (counts[a.venture_id] ?? 0) + 1
        }
      })()
      return { stage, status: "ok", summary: { attributed: pending.length, by_venture: counts } }
    }
    case "snapshot": {
      // No token is the normal state until `orbit connect ga` has been run;
      // it must never fail the nightly.
      if (!loadToken()) return { stage, status: "ok", summary: { ga: "not connected" } }
      const ga = await collectGa({ ...ctx, ventures: ctx.ventures.filter((v) => v.track) })
      return { stage, status: ga.status, summary: { ga } }
    }
    default:
      return { stage, status: "ok", summary: { skipped: "not built yet (docs/07)" } }
  }
}
