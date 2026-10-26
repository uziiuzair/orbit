import type { CSSProperties } from "react"

/**
 * Six months of a venture's ledger, one cell per fortnight, oldest on the left.
 * Shades arrive already log-scaled (lib/roster ribbonLevels) and are mixed from
 * the mood accent into a faint ink, so the ribbon holds on every ground. Dates
 * are formatted in UTC so server and client render the same titles.
 */

const DAY = 86_400_000
const fmt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })

export default function Ribbon({
  counts,
  levels,
  now,
  cellDays = 14,
}: {
  counts: number[]
  levels: number[]
  now: string
  cellDays?: number
}) {
  const end = new Date(now).getTime()
  const total = counts.reduce((s, n) => s + n, 0)
  return (
    <div
      className="r-ribbon"
      role="img"
      aria-label={total === 0 ? "No activity in six months" : `${total} events in six months`}
    >
      {counts.map((n, i) => {
        const to = end - (counts.length - 1 - i) * cellDays * DAY
        const from = to - (cellDays - 1) * DAY
        return (
          <i
            key={i}
            style={{ "--v": levels[i] ?? 0 } as CSSProperties}
            title={`${n === 1 ? "1 event" : `${n} events`}, ${fmt.format(from)} to ${fmt.format(to)}`}
          />
        )
      })}
    </div>
  )
}
