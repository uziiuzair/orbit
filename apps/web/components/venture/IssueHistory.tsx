import type { DigView } from "../../lib/data"
import { shortWhen, type HistoryLine } from "../../lib/issue-view"
import { SourceList } from "./Source"

/**
 * The issue's History, newest first, as a typeset timeline: the date in the time
 * accent, one line each, the context a sighting carried set small beneath it. A Dig
 * line opens to that Dig's full text. Every line is written by code from what the
 * tables recorded.
 */
export default function IssueHistory({ lines, digs }: { lines: HistoryLine[]; digs: DigView[] }) {
  return (
    <section className="ip-section" aria-labelledby="issue-history">
      <h3 className="v-label ip-head" id="issue-history">
        History
      </h3>
      <ol className="ip-lines ip-history">
        {lines.map((l, i) => {
          const dig = l.dig === undefined ? undefined : digs[l.dig]
          return (
            <li key={`${l.at}-${i}`} data-kind={l.kind}>
              <time className="ip-when" dateTime={l.at}>
                {shortWhen(l.at)}
              </time>
              <div className="ip-line">
                {dig ? (
                  <details className="ip-more">
                    <summary>{l.text}</summary>
                    {dig.valid.latest.map((p, j) => (
                      <p key={j} className="ip-detail">
                        {p.text}
                      </p>
                    ))}
                    {dig.valid.next_step && (
                      <p className="ip-detail">
                        <span className="ip-runin">Next</span> {dig.valid.next_step.text}
                      </p>
                    )}
                    <SourceList
                      sources={[...dig.refs.status_line, ...dig.refs.latest.flat(), ...dig.refs.next_step]}
                    />
                  </details>
                ) : (
                  <span>{l.text}</span>
                )}
                {l.detail && <p className="ip-detail">{l.detail}</p>}
                {l.sources && <SourceList sources={l.sources} />}
              </div>
            </li>
          )
        })}
      </ol>
    </section>
  )
}
