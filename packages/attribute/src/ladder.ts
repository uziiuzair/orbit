import type { Attribution, EventRow } from "@orbit/db"
import { globMatcher, type VentureConfig } from "./ventures.ts"

/**
 * The attribution ladder (docs/04), top to bottom, first match wins. Only the
 * deterministic rungs exist so far; the model classifier rung arrives with
 * packages/llm in phase 2, and until then the residual goes straight to
 * 'unknown' and the review queue.
 */

export interface Ladder {
  decide(e: EventRow): Omit<Attribution, "event_id">
}

const TRAILER = /^Venture:\s*([a-z0-9][a-z0-9-]*)\s*$/im

export function buildLadder(ventures: VentureConfig[]): Ladder {
  const known = new Set(ventures.map((v) => v.id))
  // Longest literal prefix first, so `~/ooozzy/arlo-desktop` (if it were its
  // own venture) beats `~/ooozzy/arlo*`.
  const globs = ventures
    .flatMap((v) => v.folders.map((g) => ({ id: v.id, glob: g, match: globMatcher(g) })))
    .sort((a, b) => b.glob.replace(/\*.*$/, "").length - a.glob.replace(/\*.*$/, "").length)

  return {
    decide(e) {
      // Rung 1: an explicit tag in the source system. A trailer naming an id
      // that is not in ventures.yml is ignored rather than trusted: the ladder
      // never invents a venture.
      const trailer = e.body ? TRAILER.exec(e.body)?.[1] : undefined
      if (trailer && known.has(trailer)) {
        return { venture_id: trailer, confidence: 1, method: "rule:trailer", rule_id: `Venture: ${trailer}` }
      }

      // Rung 2: folder glob. Code-lane events carry the repo folder as subject.
      if (e.subject?.startsWith("/")) {
        const hit = globs.find((g) => g.match(e.subject!))
        if (hit) return { venture_id: hit.id, confidence: 1, method: "rule:path", rule_id: hit.glob }
      }

      return { venture_id: "unknown", confidence: 0, method: "rule:none", rule_id: null }
    },
  }
}
