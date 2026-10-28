import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { open, recordObservation, saveBrief, startAgentRun } from "@orbit/db"
import { readRoster } from "./data.ts"

// Server actions call revalidatePath, which needs a Next request; here it is a no-op.
vi.mock("next/cache", () => ({ revalidatePath: () => {} }))

const { dismissGrouping } = await import("../app/ventures/actions.ts")

let home: string
let persona: string
const prev = process.env.ORBIT_HOME

// Sources are attached by writeBrief, citing the observation it records.
const suggestion = (folder: string, venture = "arlo") => ({
  folder,
  venture,
  reason: "Persona's README calls itself the Arlo onboarding flow.",
})

function writeBrief(grouping: unknown[], inputIds?: string) {
  const db = open()
  try {
    const run = startAgentRun(db, "persona", "manual", "claude-cli")
    const obs = recordObservation(db, run, "read_file", { path: "README.md" }, "     1\tPersona is the Arlo onboarding flow.\n")
    const valid = { headline: { text: "x", hot: "", waiting_count: 0, sources: [] }, paragraph: [], waiting_on_you: [], lanes: [], inbox: [], left_off: null, traffic: null, grouping_suggestions: grouping.map((g) => ({ ...(g as object), sources: [{ observation_id: obs, quote: "the Arlo onboarding flow", verified: true }] })) }
    saveBrief(db, { venture_id: "persona", date: "2026-10-27", provider: "claude-cli", model: null, input_ids: [obs], raw_json: {}, valid_json: valid, report: {}, cost_usd: null })
    if (inputIds !== undefined) db.prepare("UPDATE brief SET input_ids = ?").run(inputIds)
  } finally {
    db.close()
  }
}

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "orbit-grouping-")))
  process.env.ORBIT_HOME = join(home, "orbit")
  mkdirSync(join(home, "orbit"))
  persona = join(home, "persona")
  mkdirSync(join(persona, ".git"), { recursive: true })
  mkdirSync(join(home, "arlo", ".git"), { recursive: true })
  writeFileSync(
    join(home, "orbit", "ventures.yml"),
    `ventures:\n  arlo:\n    folders: [${join(home, "arlo")}]\n  persona:\n    folders: [${persona}]\n`,
  )
  const db = open()
  for (const [id, name] of [["arlo", "Arlo"], ["persona", "Persona"]]) {
    db.prepare("INSERT INTO venture (id, name, status) VALUES (?, ?, 'active')").run(id, name)
  }
  db.close()
})

afterEach(() => {
  if (prev === undefined) delete process.env.ORBIT_HOME
  else process.env.ORBIT_HOME = prev
  rmSync(home, { recursive: true, force: true })
})

const roster = () => {
  const r = readRoster()
  if (!r || "error" in r) throw new Error("no roster")
  return r
}

describe("the grouping suggestion", () => {
  it("names the folder as ventures.yml writes it, the venture that claims it, and the proposed one", () => {
    writeBrief([suggestion(persona)])
    expect(roster().grouping).toMatchObject({ folder: persona, from: "persona", from_name: "Persona", to: "arlo", to_name: "Arlo" })
    expect(roster().grouping!.sources[0]).toMatchObject({ label: "README.md:1", href: null, verified: true })
  })

  it("is dropped once the folder already belongs to the proposed venture, or the venture is gone", () => {
    writeBrief([suggestion(persona, "persona"), suggestion(persona, "nobody")])
    expect(roster().grouping).toBeNull()
  })

  it("survives a brief whose stored ids are not JSON", () => {
    writeBrief([suggestion(persona)], "not json")
    expect(roster().grouping).toMatchObject({ to: "arlo", sources: [{ label: "a read no longer kept" }] })
  })

  it("stays away once dismissed, and dismissing writes dismissed.json, not ventures.yml", async () => {
    writeBrief([suggestion(persona)])
    const yml = readFileSync(join(home, "orbit", "ventures.yml"), "utf8")
    await dismissGrouping(persona, "arlo")
    expect(JSON.parse(readFileSync(join(home, "orbit", "dismissed.json"), "utf8"))).toEqual({ grouping: [`${persona} -> arlo`] })
    expect(readFileSync(join(home, "orbit", "ventures.yml"), "utf8")).toBe(yml)
    expect(roster().grouping).toBeNull()
  })

  it("refuses to dismiss toward a venture ventures.yml does not have", async () => {
    await expect(dismissGrouping(persona, "nobody")).rejects.toThrow(/unknown venture nobody/)
  })
})
