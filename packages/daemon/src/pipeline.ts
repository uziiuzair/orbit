import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { attribute, finishRun, outDir, startRun, syncVentures, unattributedEvents, utcDate, type DB } from "@orbit/db"
import { buildLadder, loadVentures, type VentureConfig } from "@orbit/attribute"
import { collectGit } from "@orbit/collectors"

/**
 * The nightly stages (docs/01). Each is a function of (DB, config, clock),
 * writes its output to out/<date>/<stage>.json, and records a `run` row.
 * Phase 1 so far: collect (git) and attribute (rules ladder). The rest are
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

export function runStage(stage: Stage, ctx: PipelineContext): StageResult {
  const date = ctx.date ?? utcDate()
  const log = ctx.log ?? (() => {})
  const ventures = ctx.ventures ?? loadVentures()
  syncVentures(ctx.db, ventures)
  const run = startRun(ctx.db, stage)
  let result: StageResult
  try {
    result = execute(stage, { db: ctx.db, date, ventures, log })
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

export function runAll(ctx: PipelineContext): StageResult[] {
  return STAGES.map((s) => runStage(s, ctx))
}

function execute(
  stage: Stage,
  ctx: Required<Pick<PipelineContext, "db" | "date" | "ventures" | "log">>
): StageResult {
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
    default:
      return { stage, status: "ok", summary: { skipped: "not built yet (docs/07)" } }
  }
}
