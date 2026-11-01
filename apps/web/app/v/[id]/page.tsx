import Link from "next/link"
import { notFound } from "next/navigation"
import { DIG_PREFIX } from "@orbit/agent/queue"
import BriefStatus from "../../../components/venture/BriefStatus"
import Inbox from "../../../components/venture/Inbox"
import IssueDig from "../../../components/venture/IssueDig"
import IssueFix from "../../../components/venture/IssueFix"
import IssueHistory from "../../../components/venture/IssueHistory"
import IssuePanel from "../../../components/venture/IssuePanel"
import LaneMap from "../../../components/venture/LaneMap"
import { SourceList } from "../../../components/venture/Source"
import Traffic from "../../../components/venture/Traffic"
import Waiting from "../../../components/venture/Waiting"
import VenturesError from "../../../components/ventures/VenturesError"
import { briefingQueue } from "../../../lib/briefing-queue"
import { readIssue, readVenturePage, type IssueView } from "../../../lib/data"
import { agoText, digFailureLine, digIntro, fixOutcome, shortWhen } from "../../../lib/issue-view"
import {
  briefLaneStory,
  fallbackSentence,
  inboxItems,
  laneStory,
  sourceRefs,
  windowDays,
  type LaneStoryData,
  type Sentence,
} from "../../../lib/venture-view"
import "../../../components/venture/venture.css"

export const dynamic = "force-dynamic"

/** The briefing's sentence split around its hot phrase; null when it has none to show. */
function briefSentence(text: string, hot: string): Sentence | null {
  if (!text) return null
  const at = hot ? text.indexOf(hot) : -1
  if (at === -1) return { before: text, hot: "", after: "" }
  return { before: text.slice(0, at), hot, after: text.slice(at + hot.length) }
}

/**
 * The venture page: the agent's sentence, then three ruled panels. The
 * briefing's paragraph beside traffic and inbox, the lane map with each lane's
 * story, then what waits on the founder. The
 * briefing supplies words only; every link and label beside them is built by
 * code from what the run recorded, and everything the model wrote is rendered
 * as plain text. Until there is a briefing, every word is read off git, so the
 * page is useful the first time it opens and never says more than git knows.
 */
export default async function VenturePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ issue?: string | string[] }>
}) {
  const { id } = await params
  const { issue: issueParam } = await searchParams
  const page = readVenturePage(id)
  if (!page) notFound()
  if ("error" in page) return <VenturesError error={page.error} />
  // After the page read, so a facts issue this load just recorded can open.
  const issue = typeof issueParam === "string" && issueParam ? readIssue(id, issueParam) : null
  const { venture: v, config, graph, traffic, brief, runs, waiting } = page
  const now = new Date(graph.now)
  const obs = brief?.observations ?? new Map()
  const status = briefingQueue().status(id)

  const agentSentence = brief ? briefSentence(brief.valid.headline.text, brief.valid.headline.hot) : null
  const sentence = agentSentence ?? fallbackSentence(v.name, graph, waiting)
  // The hot phrase is the time accent when it is about what waits; otherwise the mood accent.
  const hotTone = waiting.length > 0 && (!agentSentence || /\bwait/i.test(sentence.hot)) ? "time" : "hot"
  const days = windowDays(graph)
  const hasRepo = graph.facts.length > 0

  const agentLanes = new Map((brief?.valid.lanes ?? []).map((l) => [l.lane_id, l]))
  const stories: Record<string, LaneStoryData> = {}
  for (const lane of graph.lanes) {
    const base = laneStory(lane, graph.facts, now)
    const agent = agentLanes.get(lane.id)
    stories[lane.id] = agent ? briefLaneStory(base, agent, obs) : base
  }
  // Open the story most worth reading: a lane with something waiting, then the
  // newest lane still in flight, then simply the newest.
  const initial =
    graph.lanes.find((l) => stories[l.id]!.note)?.id ??
    graph.lanes.find((l) => l.state === "open")?.id ??
    graph.lanes[0]?.id ??
    null
  const notPushed = graph.facts.some((f) => f.unpushed !== 0)

  const inbox = brief ? inboxItems(brief.valid.inbox, obs, now) : null
  const agentTraffic = brief?.valid.traffic ? { text: brief.valid.traffic.text, sources: sourceRefs(brief.valid.traffic.sources, obs) } : null
  const busy = status !== "idle"

  return (
    <div className="page v-page">
      <header className="v-top">
        <nav className="v-crumb" aria-label="Breadcrumb">
          <Link href="/">Your Orbit</Link>
          <span aria-hidden> / </span>
          <span className="v-crumb-here" aria-current="page">
            {v.name}
          </span>
        </nav>
        <BriefStatus
          id={id}
          tracked={config?.track ?? false}
          now={graph.now}
          briefAt={brief?.created_at ?? null}
          reads={brief?.reads ?? 0}
          dropped={brief?.report.dropped ?? 0}
          newEvents={runs.new_events}
          failed={runs.failed}
          runningSince={runs.running_since}
          initial={status}
          checkedAt={page.checked_at}
        />
      </header>

      <h1 className="v-lede">
        {sentence.before}
        {sentence.hot && <em data-tone={hotTone}>{sentence.hot}</em>}
        {sentence.after}
      </h1>
      {agentSentence && (
        <div className="v-lede-src">
          <SourceList sources={sourceRefs(brief!.valid.headline.sources, obs)} />
        </div>
      )}

      <div className="v-panel v-panel-brief" data-solo={!(traffic || inbox) || undefined}>
        <div className="v-panel-main">
          {brief && brief.valid.paragraph.length > 0 ? (
            <>
              <p className="v-brief">{brief.valid.paragraph.map((p) => p.text).join(" ")}</p>
              <SourceList sources={brief.valid.paragraph.flatMap((p) => sourceRefs(p.sources, obs))} />
            </>
          ) : (
            !brief && (
              <p className="v-preparing">
                <i className="v-preparing-dot" data-still={!busy || undefined} aria-hidden />
                {busy
                  ? "Preparing your briefing. Until it is ready, this page shows what git alone can tell."
                  : "No briefing yet. Until there is one, this page shows what git alone can tell."}
              </p>
            )
          )}
        </div>
        {(traffic || inbox) && (
          <aside className="v-panel-side">
            {traffic && <Traffic label={config?.domains[0] ?? v.name} traffic={traffic} agent={agentTraffic} />}
            {inbox && <Inbox items={inbox} />}
          </aside>
        )}
      </div>

      <section className="v-panel v-section v-lanes" aria-labelledby="v-lanes-label">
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

      <div className="v-panel">
        <Waiting ventureId={id} items={waiting} checked={hasRepo || brief !== null} repo={hasRepo} />
      </div>

      {issue && <Issue ventureId={id} view={issue} now={now} />}
    </div>
  )
}

const KIND_LABEL: Record<string, string> = { decide: "Decide", approve: "Approve", push: "Push", reply: "Reply", risk: "Risk" }

/**
 * One waiting item's panel, set like the page: kind as a small label, the title in
 * the display face, its latest context and sources, then Dig, Fix and History under
 * hairline rules. Dig comes first because it is the freshest word on the issue.
 */
function Issue({ ventureId, view, now }: { ventureId: string; view: IssueView; now: Date }) {
  const { issue } = view
  const labelId = "issue-title"
  const latest = view.digs[0] ?? null
  return (
    <IssuePanel key={issue.id} issueId={issue.id} labelId={labelId}>
      <p className="v-label ip-kind">
        {KIND_LABEL[issue.kind] ?? issue.kind}
        {issue.resolved_at && <span className="ip-resolved">Resolved</span>}
      </p>
      <h2 className="ip-title" id={labelId} tabIndex={-1}>
        {issue.title}
      </h2>
      {view.context && <p className="ip-context">{view.context}</p>}
      <SourceList sources={view.sources} />
      <IssueDig
        ventureId={ventureId}
        issueId={issue.id}
        initial={briefingQueue().status(`${DIG_PREFIX}${issue.id}`)}
        latest={latest}
        age={latest ? agoText(latest.at, now) : null}
        intro={digIntro(view.digCost)}
        resolved={issue.resolved_at !== null}
        failure={view.digFailure ? digFailureLine(view.digFailure.error) : null}
      />
      <IssueFix
        ventureId={ventureId}
        issueId={issue.id}
        plan={view.fixPlan}
        folders={view.folders}
        handoffs={view.handoffs.map((h) => ({
          id: h.id,
          at: h.created_at,
          when: shortWhen(h.created_at),
          text: fixOutcome(h.target, h.worktree, h.repo_path),
        }))}
      />
      <IssueHistory lines={view.history} digs={view.digs} />
    </IssuePanel>
  )
}
