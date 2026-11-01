import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { open } from "@orbit/db"
import { parseVentures } from "@orbit/attribute"
import { collectGit, parseGitLog, repoFolders } from "./git.ts"

describe("parseGitLog", () => {
  it("parses records separated by RS with fields separated by US", () => {
    const out =
      ["a1", "Me", "me@x", "2026-10-01T10:00:00+05:00", "2026-10-01T10:00:00+05:00", "feat: one", "body\nVenture: arlo\n"].join("\x1f") +
      "\x1e\n" +
      ["b2", "Me", "me@x", "2026-10-02T00:00:00Z", "2026-10-02T00:00:00Z", "fix: two", ""].join("\x1f") +
      "\x1e"
    const ev = parseGitLog("/r/arlo", out)
    expect(ev).toHaveLength(2)
    expect(ev[0]).toMatchObject({ source_ref: "a1", type: "git.commit", ts: "2026-10-01T05:00:00Z", subject: "/r/arlo", title: "feat: one" })
    expect(ev[0]!.body).toContain("Venture: arlo")
    expect(ev[1]!.body).toBeNull()
  })

  it("marks the founder's commits by name or email, case aside, and names a teammate", () => {
    const rec = (sha: string, name: string, email: string) =>
      [sha, name, email, "2026-10-01T00:00:00Z", "2026-10-01T00:00:00Z", "s", ""].join("\x1f") + "\x1e"
    const out = rec("a", "Uzair Hayat", "u@x") + rec("b", "someone", "ME@X") + rec("c", "Usman", "usman@x") + rec("d", "", "anon@x")
    const actors = parseGitLog("/r/x", out, ["uzair hayat", "me@x"]).map((e) => e.actor)
    expect(actors).toEqual(["me", "me", "Usman", "anon@x"])
  })

  it("with no identity configured every commit is the founder's; bots are skipped either way", () => {
    const rec = (sha: string, name: string, email: string) =>
      [sha, name, email, "2026-10-01T00:00:00Z", "2026-10-01T00:00:00Z", "s", ""].join("\x1f") + "\x1e"
    const ev = parseGitLog("/r/x", rec("a", "Anyone", "a@x") + rec("b", "renovate[bot]", "bot@x"))
    expect(ev.map((e) => [e.source_ref, e.actor])).toEqual([["a", "me"]])
  })

  it("returns nothing for empty output", () => {
    expect(parseGitLog("/r/x", "")).toEqual([])
  })
})

describe("collectGit", () => {
  let root: string
  const prev = process.env.ORBIT_HOME

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "orbit-git-"))
    process.env.ORBIT_HOME = join(root, ".orbit")
    const repo = join(root, "ooozzy", "demo")
    const g = (...a: string[]) => execFileSync("git", ["-C", repo, ...a], { stdio: "ignore" })
    execFileSync("git", ["init", "-q", repo])
    g("config", "user.name", "Test Founder")
    g("config", "user.email", "founder@test")
    g("commit", "--allow-empty", "-q", "-m", "first")
    g("commit", "--allow-empty", "-q", "-m", "second")
    // A teammate's commit counts, under their name; a bot's does not.
    g("-c", "user.name=Other", "-c", "user.email=o@x", "commit", "--allow-empty", "-q", "-m", "theirs")
    g("-c", "user.name=dependabot[bot]", "-c", "user.email=49699333+dependabot[bot]@users.noreply.github.com", "commit", "--allow-empty", "-q", "-m", "bump")
    execFileSync("git", ["init", "-q", join(root, "ooozzy", "empty")])
  })

  afterAll(() => {
    process.env.ORBIT_HOME = prev
    rmSync(root, { recursive: true, force: true })
  })

  it("is idempotent, reads every author but bots, writes raw output first, tolerates empty repos", () => {
    const db = open(":memory:")
    const ventures = parseVentures(
      `ventures:\n  demo:\n    folders: ["${root}/ooozzy/demo*"]\n  empty:\n    folders: ["${root}/ooozzy/empty"]\n`
    )
    const ctx = { db, date: "2026-10-27", ventures, log: () => {} }
    const first = collectGit(ctx)
    expect(first.status).toBe("ok")
    expect(first.inserted).toBe(3)
    const again = collectGit(ctx)
    expect(again.inserted + again.updated).toBe(0)
    const rows = db.prepare("SELECT title, actor FROM events ORDER BY title").all()
    expect(rows).toEqual([
      { title: "first", actor: "me" },
      { title: "second", actor: "me" },
      { title: "theirs", actor: "Other" },
    ])
    const raw = JSON.parse(readFileSync(join(root, ".orbit", "out", "2026-10-27", "git-demo.json"), "utf8"))
    expect(raw[0].stdout).toContain("second")
  })

  it("skips worktree checkouts, which have a .git file", () => {
    const repo = join(root, "ooozzy", "demo")
    execFileSync("git", ["-C", repo, "worktree", "add", "-q", join(root, "ooozzy", "demo-wt")], { stdio: "ignore" })
    expect(repoFolders([`${root}/ooozzy/demo*`])).toEqual([repo])
  })
})
