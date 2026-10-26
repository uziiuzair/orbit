import type { WaitingItem } from "../../lib/venture-view"
import Source from "./Source"

/**
 * The most important block on the page: what costs something to ignore. Each
 * item is a bold title, a line of context, and where it came from, behind a
 * time-accent dot because every one of them is something still open.
 */
export default function Waiting({ items, checked }: { items: WaitingItem[]; checked: boolean }) {
  return (
    <section className="v-section v-waiting" aria-labelledby="v-waiting-label">
      <h2 className="v-label" id="v-waiting-label">
        Waiting on you
        {items.length > 0 && <span className="v-label-count tabular">{items.length}</span>}
      </h2>
      {!checked ? (
        <p className="v-empty">Nothing to check yet: none of this venture&rsquo;s folders is a git repository.</p>
      ) : items.length === 0 ? (
        <p className="v-clear">
          <i className="v-clear-dot" aria-hidden />
          <span>
            <em>All clear.</em> Everything is pushed and committed, and no worktree is left over.
          </span>
        </p>
      ) : (
        <ul className="v-wait">
          {items.map((item) => (
            <li key={item.key} data-kind={item.kind}>
              <i className="v-wait-dot" aria-hidden />
              <div>
                <strong>{item.title}</strong>
                <small>
                  {item.context}
                  <Source sources={item.sources} />
                </small>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
