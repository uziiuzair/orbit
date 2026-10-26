import type { DB, EventInput } from "@orbit/db"
import type { VentureConfig } from "@orbit/attribute"

export interface RunContext {
  db: DB
  /** Run date, YYYY-MM-DD; names the out/ folder. */
  date: string
  ventures: VentureConfig[]
  log: (msg: string, extra?: Record<string, unknown>) => void
}

export interface CollectResult {
  provider: string
  sources: number
  inserted: number
  updated: number
  status: "ok" | "partial" | "failed"
  errors: string[]
}

/** Parsed but not yet ingested; what a parser hands back for tests to assert on. */
export type ParsedEvents = EventInput[]
