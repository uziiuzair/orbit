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
    // Someone else's commit must not reach the founder's ledger.
    g("-c", "user.name=Other", "-c", "user.email=o@x", "commit", "--allow-empty", "-q", "-m", "theirs")
    execFileSync("git", ["init", "-q", join(root, "ooozzy", "empty")])
  })

  afterAll(() => {
    process.env.ORBIT_HOME = prev
    rmSync(root, { recursive: true, force: true })
  })

  it("is idempotent, filters by author, writes raw output first, tolerates empty repos", () => {
    const db = open(":memory:")
    const ventures = parseVentures(
      `ventures:\n  demo:\n    folders: ["${root}/ooozzy/demo*"]\n  empty:\n    folders: ["${root}/ooozzy/empty"]\n`
    )
    const ctx = { db, date: "2026-10-27", ventures, log: () => {} }
    const first = collectGit(ctx)
    expect(first.status).toBe("ok")
    expect(first.inserted).toBe(2)
    const again = collectGit(ctx)
    expect(again.inserted + again.updated).toBe(0)
    expect(db.prepare("SELECT COUNT(*) FROM events").pluck().get()).toBe(2)
    const raw = JSON.parse(readFileSync(join(root, ".orbit", "out", "2026-10-27", "git-demo.json"), "utf8"))
    expect(raw[0].stdout).toContain("second")
  })

  it("skips worktree checkouts, which have a .git file", () => {
    const repo = join(root, "ooozzy", "demo")
    execFileSync("git", ["-C", repo, "worktree", "add", "-q", join(root, "ooozzy", "demo-wt")], { stdio: "ignore" })
    expect(repoFolders([`${root}/ooozzy/demo*`])).toEqual([repo])
  })
})
