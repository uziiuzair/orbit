import type { CSSProperties } from "react"
import type { LaneStoryData } from "../../lib/venture-view"
import Source from "./Source"

const STATE_LABEL: Record<LaneStoryData["state"], string> = { merged: "Merged", open: "In flight", idle: "Idle" }

/** The selected lane, told underneath the map: headline, what it did, where it stopped. */
export default function LaneStory({ story, stroke }: { story: LaneStoryData; stroke: string }) {
  return (
    <div className="v-story" aria-live="polite" style={{ "--lane": stroke } as CSSProperties}>
      <div className="v-label v-story-label">
        <i className="v-story-swatch" data-state={story.state} aria-hidden />
        Selected lane: <span className="v-story-name">{story.short}</span>
        <span className="v-story-state" data-state={story.state}>
          {STATE_LABEL[story.state]}
        </span>
      </div>
      <h3 className="v-story-title">{story.title}</h3>
      <p>
        {story.body}
        <Source sources={story.sources} />
      </p>
    </div>
  )
}
