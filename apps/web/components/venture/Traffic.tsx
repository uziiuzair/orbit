import type { Traffic as TrafficData } from "../../lib/data"
import { trafficSentence } from "../../lib/ga-match"

/**
 * The venture's traffic: one sentence and the last 14 days as bars, the
 * newest day lit. Read from the GA snapshots, so it is as fresh as the last
 * snapshot run. Code writes the sentence until the agent phrases it.
 */
export default function Traffic({ label, traffic }: { label: string; traffic: TrafficData }) {
  const { days, comparison } = traffic
  const max = Math.max(1, ...days.map((d) => d.users))
  const sentence = trafficSentence(comparison)
  const tone = comparison.change_pct === null ? undefined : comparison.change_pct > 0 ? "up" : "down"

  return (
    <section className="v-traffic" aria-labelledby="v-traffic-label">
      <h2 className="v-label" id="v-traffic-label">
        {label} traffic
      </h2>
      {days.length === 0 ? (
        <p className="v-empty">
          No traffic collected yet. It arrives with the next nightly run, or now with <code>orbit run snapshot</code>.
        </p>
      ) : (
        <>
          <div
            className="v-spark"
            role="img"
            aria-label={`Visitors per day, ${days[0]!.date} to ${days[days.length - 1]!.date}: ${days.map((d) => d.users).join(", ")}`}
          >
            {days.map((d, i) => (
              <i
                key={d.date}
                title={`${d.date}: ${d.users.toLocaleString("en")} ${d.users === 1 ? "visitor" : "visitors"}`}
                data-now={i === days.length - 1 || undefined}
                style={{ height: `${(d.users / max) * 100}%` }}
              />
            ))}
          </div>
          <p className="v-traffic-line">
            {sentence.split(/(\d+%)/).map((part, i) =>
              i % 2 === 1 ? (
                <em key={i} data-tone={tone}>
                  {part}
                </em>
              ) : (
                part
              )
            )}
          </p>
        </>
      )}
    </section>
  )
}
