import type { InboxItem } from "../../lib/venture-view"
import Source from "./Source"

/**
 * The few email threads the briefing says matter for this venture. Subject,
 * sender and age come from the recorded Gmail read, and the link is built by
 * code from the thread id that read returned; only the "why" is the agent's,
 * shown as plain text. A thread someone else had the last word on is marked
 * unanswered in the time accent.
 */
export default function Inbox({ items }: { items: InboxItem[] }) {
  return (
    <section className="v-inbox" aria-labelledby="v-inbox-label">
      <h2 className="v-label" id="v-inbox-label">
        In your inbox
        {items.length > 0 && <span className="v-label-count tabular">{items.length}</span>}
      </h2>
      {items.length === 0 ? (
        <p className="v-empty">No thread in the briefing&rsquo;s email window needs you for this venture.</p>
      ) : (
        <ul className="v-threads">
          {items.map((t) => (
            <li key={t.thread_id} data-unanswered={t.unanswered_days !== null || undefined}>
              <div className="v-thread-head">
                {t.href ? (
                  <a className="v-thread-subject" href={t.href} target="_blank" rel="noreferrer">
                    {t.subject ?? "Open the thread"}
                  </a>
                ) : (
                  <span className="v-thread-subject">{t.subject ?? "A thread from the briefing"}</span>
                )}
              </div>
              <div className="v-thread-meta">
                {t.from && <span className="v-thread-from">{t.from}</span>}
                {t.unanswered_days !== null ? (
                  <em className="tabular">
                    unanswered {t.unanswered_days} {t.unanswered_days === 1 ? "day" : "days"}
                  </em>
                ) : (
                  t.age && <span className="tabular">{t.age}</span>
                )}
              </div>
              <p className="v-thread-why">
                {t.why}
                <Source sources={t.sources} />
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
