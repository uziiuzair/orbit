import Link from "next/link"
import { notFound } from "next/navigation"
import LaneMap from "../../../components/venture/LaneMap"
import Traffic from "../../../components/venture/Traffic"
import Waiting from "../../../components/venture/Waiting"
import VenturesError from "../../../components/ventures/VenturesError"
import { readVenturePage } from "../../../lib/data"
import { factsToWaiting, fallbackSentence, laneStory, windowDays, type LaneStoryData } from "../../../lib/venture-view"
import "../../../components/venture/venture.css"

export const dynamic = "force-dynamic"

/**
 * The venture page, top half: the sentence, what waits on the founder, and the
 * lane map. Until the agent has prepared a briefing, every word here is read
 * off git by code, so the page is useful the first time it opens and never
 * says more than git knows.
 */
export default async function VenturePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const page = readVenturePage(id)
  if (!page) notFound()
  if ("error" in page) return <VenturesError error={page.error} />
  const { venture: v, config, graph, traffic } = page
  const now = new Date(graph.now)

  const waiting = factsToWaiting(graph.facts)
  const sentence = fallbackSentence(v.name, graph, waiting)
  const days = windowDays(graph)
  const hasRepo = graph.facts.length > 0

  const stories: Record<string, LaneStoryData> = {}
  for (const lane of graph.lanes) stories[lane.id] = laneStory(lane, graph.facts, now)
  // Open the story most worth reading: a lane with something waiting, then the
  // newest lane still in flight, then simply the newest.
  const initial =
    graph.lanes.find((l) => stories[l.id]!.note)?.id ??
    graph.lanes.find((l) => l.state === "open")?.id ??
    graph.lanes[0]?.id ??
    null
  const notPushed = graph.facts.some((f) => f.unpushed !== 0)

  return (
    <div className="page v-page">
      <nav className="v-crumb" aria-label="Breadcrumb">
        <Link href="/">Your Orbit</Link>
        <span aria-hidden> / </span>
        <span className="v-crumb-here" aria-current="page">
          {v.name}
        </span>
      </nav>

      <h1 className="v-lede">
        {sentence.before}
        <em data-tone={waiting.length > 0 ? "time" : "hot"}>{sentence.hot}</em>
        {sentence.after}
      </h1>

      {page.brief === null && (
        <p className="v-preparing">
          <i className="v-preparing-dot" aria-hidden />
          Preparing your briefing. Until it is ready, this page shows what git alone can tell.
        </p>
      )}

      <Waiting items={waiting} checked={hasRepo} />

      <section className="v-section v-lanes" aria-labelledby="v-lanes-label">
        <h2 className="v-label" id="v-lanes-label">
          Lanes · last {days} {days === 1 ? "day" : "days"}
        </h2>
        {!hasRepo ? (
          <p className="v-empty">
            No git repository in {v.name}&rsquo;s folders, so there are no lanes to draw.
            {config && config.folders.length > 0 && (
              <span className="v-folders">
                {config.folders.map((f) => (
                  <code key={f}>{f}</code>
                ))}
              </span>
            )}
          </p>
        ) : (
          <>
            <LaneMap graph={graph} stories={stories} notPushed={notPushed} initial={initial} />
            {graph.lanes.length === 0 && (
              <p className="v-empty">
                No branch left or rejoined {graph.trunk_label} in the last {days} days. Work committed straight to{" "}
                {graph.trunk_label} does not draw a lane.
              </p>
            )}
          </>
        )}
      </section>

      {traffic && (
        <div className="v-foot">
          <Traffic label={config?.domains[0] ?? v.name} traffic={traffic} />
        </div>
      )}
    </div>
  )
}
