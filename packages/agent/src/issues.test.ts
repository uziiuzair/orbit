import { describe, expect, it } from "vitest"
import { factsToWaiting } from "@orbit/collectors"
import { briefingIssueInputs, inferRepo } from "./issues.ts"
import type { ValidBriefing } from "./schema.ts"

const folders = ["/p/web", "/p/web-admin", "/p/api"]

const obs = new Map<string, { tool: string; input: string }>([
  ["e-web", { tool: "exec", input: JSON.stringify({ argv: ["git", "log"], cwd: "/p/web" }) }],
  ["e-wt", { tool: "exec", input: JSON.stringify({ argv: ["git", "log"], cwd: "/p/web/.claude/worktrees/x" }) }],
  ["e-admin", { tool: "exec", input: JSON.stringify({ argv: ["ls"], cwd: "/p/web-admin/src" }) }],
  ["e-nocwd", { tool: "exec", input: JSON.stringify({ argv: ["ls"] }) }],
  ["r-api", { tool: "read_file", input: JSON.stringify({ path: "/p/api/README.md" }) }],
  ["r-rel", { tool: "read_file", input: JSON.stringify({ path: "docs/plan.md" }) }],
  ["r-out", { tool: "read_file", input: JSON.stringify({ path: "/elsewhere/x.md" }) }],
  ["lanes", { tool: "lanes", input: JSON.stringify({ folders }) }],
  ["gmail", { tool: "gmail.thread", input: JSON.stringify({ threadId: "abc" }) }],
])

const cite = (...ids: string[]) => ids.map((observation_id) => ({ observation_id }))

describe("inferRepo", () => {
  it("infers the repo from cited exec cwd and read_file path; ambiguous or none is null", () => {
    expect(inferRepo(cite("e-web"), obs, folders)).toBe("web")
    // A worktree lies under its repo's folder.
    expect(inferRepo(cite("e-wt", "e-web"), obs, folders)).toBe("web")
    // Longest prefix: /p/web-admin is not under /p/web.
    expect(inferRepo(cite("e-admin"), obs, folders)).toBe("web-admin")
    expect(inferRepo(cite("r-api", "gmail"), obs, folders)).toBe("api")
    // Defaults follow the tools server: no cwd and relative paths mean the first folder.
    expect(inferRepo(cite("e-nocwd"), obs, folders)).toBe("web")
    expect(inferRepo(cite("r-rel"), obs, folders)).toBe("web")
    // Two repos, none, outside every folder, an unknown id, or no sources: null.
    expect(inferRepo(cite("e-web", "r-api"), obs, folders)).toBeNull()
    expect(inferRepo(cite("lanes", "gmail"), obs, folders)).toBeNull()
    expect(inferRepo(cite("r-out"), obs, folders)).toBeNull()
    expect(inferRepo(cite("missing"), obs, folders)).toBeNull()
    expect(inferRepo([], obs, folders)).toBeNull()
  })
})

type Agent = ValidBriefing["waiting_on_you"]

const item = (over: Partial<Agent[number]>): Agent[number] => ({
  title: "t",
  context: "c",
  kind: "decide",
  issue_id: null,
  sources: [{ observation_id: "e-api", quote: "q", verified: true }],
  ...over,
})

describe("briefingIssueInputs", () => {
  it("drops agent items that repeat a facts item and maps indexes back", () => {
    const facts = factsToWaiting([{ repo: "web", trunk: "main", unpushed: 3, dirty: [], removable_worktrees: [] }])
    const agent: Agent = [
      item({ kind: "push", title: "Push main", context: "3 commits wait." }),
      item({ title: "Pick a pricing tier", issue_id: "01JOLD", sources: [{ observation_id: "r-api", quote: "q", verified: true }] }),
      item({ kind: "reply", title: "Answer billing" }),
    ]
    const out = briefingIssueInputs("orbit", facts, agent, obs, folders)

    expect(out.facts).toEqual([
      {
        id: `facts:orbit:${facts[0]!.key}`,
        origin: "facts",
        kind: "push",
        title: facts[0]!.title,
        context: facts[0]!.context,
        repo: "web",
        sources: facts[0]!.sources,
      },
    ])
    expect(out.agentIndex).toEqual([1, 2])
    expect(out.agent).toEqual([
      { id: "01JOLD", origin: "agent", kind: "decide", title: "Pick a pricing tier", context: "c", repo: "api", sources: agent[1]!.sources },
      { id: null, origin: "agent", kind: "reply", title: "Answer billing", context: "c", repo: null, sources: agent[2]!.sources },
    ])
  })

  it("drops agent push items when git shows nothing unpushed, as the page does", () => {
    const facts = factsToWaiting([{ repo: "web", trunk: "main", unpushed: 0, dirty: [], removable_worktrees: [] }])
    const agent: Agent = [item({ kind: "push", title: "Push the docs tag", context: "A tag is local." }), item({ kind: "reply", title: "Answer billing" })]
    const out = briefingIssueInputs("orbit", facts, agent, obs, folders)
    expect(out.agentIndex).toEqual([1])
    expect(out.agent.map((a) => a.title)).toEqual(["Answer billing"])
  })
})
