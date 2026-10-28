import { execFileSync } from "node:child_process"
import { EventEmitter } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { computeLanes, factsToWaiting, repoFolders } from "@orbit/collectors"
import { loadVentures } from "@orbit/attribute"
import { getIssue, issueHandoffs, open, recordIssues, type DB } from "@orbit/db"
import { executeOpen, findConduitShim, planOpen, previewFix, startFixFor, type OpenPlan } from "./fix.ts"
import { factsIssueInputs } from "./issues.ts"

// What the Terminal or copied command prints when claude does not start the session.
const FAIL = ` || echo "Orbit: Claude Code could not start the fix session; see the message above."`
const FAIL_AS = ` || echo \\"Orbit: Claude Code could not start the fix session; see the message above.\\"`
const HINT = "Install or update Conduit's command line tool in Conduit Settings to open fixes there."

const base = {
  repoPath: "/Users/u/orbit",
  cwd: "/Users/u/orbit",
  slug: "fix-push-main-000001" as string | null,
  name: "Fix: Push main",
  briefPath: "/Users/u/.orbit/handoffs/01X.md",
}
const v2 = { path: "/usr/local/bin/conduit", version: "v2" as const }
const v1 = { path: "/usr/local/bin/conduit", version: "v1" as const }

/** A child process that records how it was spawned and exits as told. */
function fakeSpawn(results: Array<{ code: number; stderr?: string } | "hang">) {
  const calls: Array<{ cmd: string; args: string[]; opts: Record<string, unknown> }> = []
  const kills: string[] = []
  const fn = ((cmd: string, args: string[], opts: Record<string, unknown>) => {
    calls.push({ cmd, args, opts })
    const r = results.shift() ?? { code: 0 }
    const child = Object.assign(new EventEmitter(), {
      stderr: new EventEmitter(),
      unref: () => {},
      kill: () => {
        kills.push(cmd)
        return true
      },
    })
    if (r !== "hang") {
      setTimeout(() => {
        if (r.stderr) child.stderr.emit("data", Buffer.from(r.stderr))
        child.emit("close", r.code)
      }, 0)
    }
    return child
  }) as unknown as NonNullable<Parameters<typeof executeOpen>[1]>
  return { fn, calls, kills }
}

describe("planOpen", () => {
  it("plans conduit with a v2 shim and passes the slug only for fresh worktrees", () => {
    const fresh = planOpen({ mode: "auto", platform: "darwin", shim: v2, conduitAppInstalled: true, ...base })
    expect(fresh.target).toBe("conduit")
    expect(fresh.hint).toBeNull()
    expect(fresh.argv).toEqual([
      "/usr/local/bin/conduit", "/Users/u/orbit", "--agent", "claude", "--worktree", "fix-push-main-000001",
      "--name", "Fix: Push main", "--prompt-file", "/Users/u/.orbit/handoffs/01X.md",
    ])
    const inPlace = planOpen({ mode: "conduit", platform: "linux", shim: v2, conduitAppInstalled: false, ...base, cwd: "/Users/u/orbit/.claude/worktrees/wt", slug: null })
    expect(inPlace.target).toBe("conduit")
    expect(inPlace.argv).toEqual([
      "/usr/local/bin/conduit", "/Users/u/orbit/.claude/worktrees/wt", "--agent", "claude",
      "--name", "Fix: Push main", "--prompt-file", "/Users/u/.orbit/handoffs/01X.md",
    ])
    expect(inPlace.command).toBe(`cd '/Users/u/orbit/.claude/worktrees/wt' && claude "$(cat '/Users/u/.orbit/handoffs/01X.md')"${FAIL}`)
  })

  it("falls back to terminal on darwin with a v1 shim, with the update hint", () => {
    const p = planOpen({ mode: "auto", platform: "darwin", shim: v1, conduitAppInstalled: true, ...base })
    expect(p.target).toBe("terminal")
    expect(p.hint).toBe(HINT)
    expect(p.argv).toEqual([
      "osascript",
      "-e",
      `tell application "Terminal" to do script "cd '/Users/u/orbit' && claude --worktree 'fix-push-main-000001' \\"$(cat '/Users/u/.orbit/handoffs/01X.md')\\"${FAIL_AS}"`,
      "-e",
      'tell application "Terminal" to activate',
    ])
    // mode conduit without a v2 shim falls back exactly like auto
    expect(planOpen({ mode: "conduit", platform: "darwin", shim: v1, conduitAppInstalled: true, ...base })).toEqual(p)
    // no shim but the app is installed: same hint; no shim and no app: none
    expect(planOpen({ mode: "auto", platform: "darwin", shim: null, conduitAppInstalled: true, ...base }).hint).toBe(HINT)
    expect(planOpen({ mode: "auto", platform: "darwin", shim: null, conduitAppInstalled: false, ...base }).hint).toBeNull()
    // a foreign `conduit` is not ours: treated as no shim
    const foreign = planOpen({ mode: "auto", platform: "darwin", shim: { path: "/bin/conduit", version: null }, conduitAppInstalled: false, ...base })
    expect(foreign.target).toBe("terminal")
    expect(foreign.hint).toBeNull()
  })

  it("plans copy on linux and win32", () => {
    for (const platform of ["linux", "win32"] as const) {
      for (const mode of ["auto", "terminal", "copy"] as const) {
        const p = planOpen({ mode, platform, shim: null, conduitAppInstalled: false, ...base })
        expect(p.target).toBe("copy")
        expect(p.argv).toBeNull()
        expect(p.command).toBe(`cd '/Users/u/orbit' && claude --worktree 'fix-push-main-000001' "$(cat '/Users/u/.orbit/handoffs/01X.md')"${FAIL}`)
      }
    }
    // copy is copy even with a v2 shim on darwin
    expect(planOpen({ mode: "copy", platform: "darwin", shim: v2, conduitAppInstalled: true, ...base }).target).toBe("copy")
  })

  it("quotes hostile titles and spaced paths", () => {
    const name = `Fix: "x" $(rm -rf ~) \`y\``
    const p = planOpen({ mode: "terminal", platform: "darwin", shim: null, conduitAppInstalled: false,
      repoPath: "/Users/u/my repo", cwd: "/Users/u/my repo", slug: "fix-a-000001", name, briefPath: "/Users/u/.orbit/handoffs/01X.md" })
    expect(p.command).toBe(`cd '/Users/u/my repo' && claude --worktree 'fix-a-000001' "$(cat '/Users/u/.orbit/handoffs/01X.md')"${FAIL}`)
    expect(p.argv![2]).toContain(`cd '/Users/u/my repo'`)
    // the name never appears in the terminal command
    expect(p.argv!.join(" ")).not.toContain("rm -rf")
    // in the conduit argv it is one element, unmodified
    const c = planOpen({ mode: "auto", platform: "darwin", shim: v2, conduitAppInstalled: true,
      repoPath: "/Users/u/my repo", cwd: "/Users/u/my repo", slug: "fix-a-000001", name, briefPath: "/Users/u/.orbit/handoffs/01X.md" })
    expect(c.argv![1]).toBe("/Users/u/my repo")
    expect(c.argv![c.argv!.indexOf("--name") + 1]).toBe(name)
    expect(c.argv!.filter((a) => a.includes("rm -rf"))).toEqual([name])

    // a single quote in a path is closed, escaped and reopened; AppleScript sees escaped quotes and backslashes
    const q = planOpen({ mode: "terminal", platform: "darwin", shim: null, conduitAppInstalled: false,
      repoPath: `/Users/u/it's \\ "here"`, cwd: `/Users/u/it's \\ "here"`, slug: null, name, briefPath: "/b.md" })
    expect(q.command).toBe(`cd '/Users/u/it'\\''s \\ "here"' && claude "$(cat '/b.md')"${FAIL}`)
    expect(q.argv![2]).toBe(
      `tell application "Terminal" to do script "cd '/Users/u/it'\\\\''s \\\\ \\"here\\"' && claude \\"$(cat '/b.md')\\"${FAIL_AS}"`,
    )
  })

  it("plans a trust-first open: plain claude in cwd, no brief, no worktree, no prompt", () => {
    const trust = { ...base, trustFirst: true }
    const t = planOpen({ mode: "terminal", platform: "darwin", shim: null, conduitAppInstalled: false, ...trust })
    expect(t.target).toBe("terminal")
    expect(t.command).toBe(`cd '/Users/u/orbit' && claude`)
    expect(t.argv![2]).toBe(`tell application "Terminal" to do script "cd '/Users/u/orbit' && claude"`)
    const c = planOpen({ mode: "copy", platform: "darwin", shim: v2, conduitAppInstalled: true, ...trust })
    expect(c).toMatchObject({ target: "copy", argv: null, command: `cd '/Users/u/orbit' && claude` })
    const k = planOpen({ mode: "auto", platform: "darwin", shim: v2, conduitAppInstalled: true, ...trust })
    expect(k.target).toBe("conduit")
    expect(k.argv).toEqual(["/usr/local/bin/conduit", "/Users/u/orbit", "--agent", "claude", "--name", "Trust: orbit"])
  })

  it("the fix command says so when claude does not start, and runs exactly what it means", () => {
    const d = realpathSync(mkdtempSync(join(tmpdir(), "orbit-cmd-")))
    try {
      const brief = join(d, "it's a \"brief\".md")
      writeFileSync(brief, "hello")
      const p = planOpen({ mode: "copy", platform: "linux", shim: null, conduitAppInstalled: false, repoPath: d, cwd: d, slug: null, name: "x", briefPath: brief })
      // No claude on PATH: the shell reports it, then Orbit's line follows.
      const out = execFileSync("/bin/sh", ["-c", `${p.command} 2>/dev/null`], { env: { PATH: "/usr/bin:/bin" }, encoding: "utf8" })
      expect(out).toBe("Orbit: Claude Code could not start the fix session; see the message above.\n")
    } finally {
      rmSync(d, { recursive: true, force: true })
    }
  })
})

describe("findConduitShim", () => {
  it("findConduitShim reads v2, v1 and foreign files", () => {
    const files: Record<string, string> = {
      "/a/conduit": "#!/bin/sh\n# conduit-cli-shim-v2\nexec ...",
      "/b/conduit": "#!/bin/sh\n# conduit-cli-shim-v1\n",
      "/c/conduit": "\x7fELF binary of someone else",
    }
    const read = (p: string) => files[p] ?? null
    expect(findConduitShim("/x:/a:/b", read)).toEqual({ path: "/a/conduit", version: "v2" })
    expect(findConduitShim("/x:/b:/a", read)).toEqual({ path: "/b/conduit", version: "v1" })
    expect(findConduitShim("/c:/a", read)).toEqual({ path: "/c/conduit", version: null })
    expect(findConduitShim("/x:/y", read)).toBeNull()
    expect(findConduitShim("", read)).toBeNull()
  })
})

describe("executeOpen", () => {
  const terminal = planOpen({ mode: "terminal", platform: "darwin", shim: null, conduitAppInstalled: false, ...base })

  it("spawns the plan's argv detached and reports a clean exit", async () => {
    const s = fakeSpawn([{ code: 0 }])
    expect(await executeOpen(terminal, s.fn)).toEqual({ ok: true })
    expect(s.calls).toHaveLength(1)
    expect([s.calls[0]!.cmd, ...s.calls[0]!.args]).toEqual(terminal.argv)
    expect(s.calls[0]!.opts.detached).toBe(true)
  })

  it("reports the first stderr line on a non-zero exit", async () => {
    const s = fakeSpawn([{ code: 1, stderr: "execution error: Not authorised\nmore\n" }])
    expect(await executeOpen(terminal, s.fn)).toEqual({ ok: false, error: "execution error: Not authorised" })
  })

  it("treats no exit within 10 s as failure", async () => {
    vi.useFakeTimers()
    try {
      const s = fakeSpawn(["hang"])
      const result = executeOpen(terminal, s.fn)
      await vi.advanceTimersByTimeAsync(10_000)
      const r = await result
      expect(r.ok).toBe(false)
      expect(r.error).toMatch(/10 s/)
      expect(s.kills).toEqual(["osascript"])
    } finally {
      vi.useRealTimers()
    }
  })

  it("does nothing for a copy plan", async () => {
    const s = fakeSpawn([])
    const copy: OpenPlan = { target: "copy", argv: null, command: "cd x", hint: null }
    expect(await executeOpen(copy, s.fn)).toEqual({ ok: true })
    expect(s.calls).toHaveLength(0)
  })
})

// Layout, built fresh in a mkdtemp dir:
//   orbit/            ORBIT_HOME (ventures.yml, orbit.sqlite, handoffs/)
//   home/             HOME
//   products/app      the venture's first repo, with a dirty worktree in wt/
//   products/api      its second repo
//   products/notes    a plain folder, not a git repo
describe("startFixFor", () => {
  let dir: string
  let app: string
  let api: string
  let notes: string
  let wt: string
  let db: DB
  const saved = { ORBIT_HOME: process.env.ORBIT_HOME, HOME: process.env.HOME }
  const now = new Date("2026-10-28T09:00:00Z")
  const linux = { platform: "linux" as const, pathEnv: "", conduitAppInstalled: false }

  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, stdio: "pipe" })

  beforeAll(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "orbit-fix-")))
    process.env.ORBIT_HOME = join(dir, "orbit")
    process.env.HOME = join(dir, "home")
    mkdirSync(join(dir, "orbit"), { recursive: true })
    mkdirSync(join(dir, "home"), { recursive: true })
    app = join(dir, "products", "app")
    api = join(dir, "products", "api")
    notes = join(dir, "products", "notes")
    wt = join(dir, "wt")
    for (const repo of [app, api]) {
      mkdirSync(repo, { recursive: true })
      git(repo, "init", "-q", "-b", "main")
      writeFileSync(join(repo, "README.md"), "hi\n")
      git(repo, "add", ".")
      git(repo, "commit", "-q", "-m", "init")
    }
    mkdirSync(notes, { recursive: true })
    git(app, "worktree", "add", "-q", "-b", "feature", wt)
    writeFileSync(join(wt, "draft.txt"), "uncommitted\n")
    writeFileSync(
      join(dir, "orbit", "ventures.yml"),
      `ventures:\n  app:\n    name: App\n    folders:\n      - ${app}\n      - ${api}\n  solo:\n    name: Solo\n    folders:\n      - ${notes}\n`,
    )
    db = open()
  })

  afterAll(() => {
    db.close()
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    rmSync(dir, { recursive: true, force: true })
  })

  afterEach(() => {
    db.exec("DELETE FROM handoff; DELETE FROM dig; DELETE FROM issue_sighting; DELETE FROM issue")
  })

  const agentIssue = (ventureId: string, repo: string | null, title = "Pick a payments provider") =>
    recordIssues(db, {
      ventureId,
      now: new Date("2026-10-27T09:00:00Z"),
      source: "brief:r0",
      facts: null,
      agent: [{ id: null, origin: "agent", kind: "decide", title, context: "Stripe or Paddle, the checkout waits on it.", repo, sources: [] }],
    }).agent[0]!

  it("fix on resolved and unknown issues", async () => {
    const id = agentIssue("app", "api")
    // a later briefing no longer lists it: resolved since the page loaded
    recordIssues(db, { ventureId: "app", now: new Date("2026-10-28T08:00:00Z"), source: "brief:r1", facts: null, agent: [] })
    expect(db.prepare("SELECT resolved_at FROM issue WHERE id = ?").pluck().get(id)).not.toBeNull()

    const s = fakeSpawn([{ code: 0 }])
    const r = await startFixFor(id, {}, { platform: "darwin", pathEnv: "", conduitAppInstalled: false, spawnFn: s.fn, now })
    expect(r.target).toBe("terminal")
    expect(r.worktree).toMatch(/^fix-pick-a-payments-provider-[a-z0-9]{6}$/)
    expect(r.worktree!.endsWith(r.handoffId!.slice(-6).toLowerCase())).toBe(true)
    expect(r.command).toBe(`cd '${api}' && claude --worktree '${r.worktree}' "$(cat '${join(dir, "orbit", "handoffs", `${r.handoffId}.md`)}')"${FAIL}`)
    expect(s.calls.map((c) => c.cmd)).toEqual(["osascript"])

    const rows = issueHandoffs(db, id)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: r.handoffId, target: "terminal", repo_path: api, worktree: r.worktree, created_at: "2026-10-28T09:00:00Z" })
    const brief = readFileSync(rows[0]!.brief_path, "utf8")
    expect(brief).toContain("# Fix: Pick a payments provider")
    expect(brief).toContain("Stripe or Paddle")

    await expect(startFixFor("01JNOTANISSUE0000000000000", {}, linux)).rejects.toThrow("That issue is no longer known to Orbit. Refresh the page.")
  })

  it("facts dirty issue opens in its worktree with no slug", async () => {
    const facts = factsToWaiting(computeLanes(repoFolders([app, api]), now).facts)
    const dirty = facts.find((f) => f.key.includes(":dirty:"))
    expect(dirty?.worktree).toBe(wt)
    const ids = recordIssues(db, { ventureId: "app", now, source: "facts", facts: factsIssueInputs("app", facts), agent: null }).facts
    const id = ids[facts.indexOf(dirty!)]!

    const r = await startFixFor(id, {}, { ...linux, now })
    expect(r.target).toBe("copy")
    expect(r.worktree).toBeNull()
    expect(r.command).toBe(`cd '${wt}' && claude "$(cat '${join(dir, "orbit", "handoffs", `${r.handoffId}.md`)}')"${FAIL}`)
    expect(issueHandoffs(db, id)[0]).toMatchObject({ target: "copy", repo_path: app, worktree: null })
    expect(readFileSync(issueHandoffs(db, id)[0]!.brief_path, "utf8")).toContain("in place, in the existing checkout")
  })

  it("a facts issue whose item is gone opens in the repo's main checkout", async () => {
    const [id] = recordIssues(db, {
      ventureId: "app",
      now,
      source: "facts",
      facts: [{ id: "facts:app:api:push", origin: "facts", kind: "push", title: "Push main in api", context: "2 commits are only on this Mac.", repo: "api", sources: [] }],
      agent: null,
    }).facts
    const r = await startFixFor(id!, {}, { ...linux, now })
    expect(r.worktree).toBeNull()
    expect(r.command.startsWith(`cd '${api}' && claude "$(cat `)).toBe(true)
  })

  it("chooses the folder: given, issue repo, only folder, else asks", async () => {
    const id = agentIssue("app", null)
    await expect(startFixFor(id, {}, linux)).rejects.toThrow("Pick a folder for this fix.")
    await expect(startFixFor(id, { repoPath: notes }, linux)).rejects.toThrow(/not one of App's folders/)
    const given = await startFixFor(id, { repoPath: app }, { ...linux, now })
    expect(given.command.startsWith(`cd '${app}' && claude --worktree `)).toBe(true)

    // the only folder, and it is not a git repo: no worktree
    const solo = agentIssue("solo", null, "Write the launch post")
    const r = await startFixFor(solo, {}, { ...linux, now })
    expect(r.worktree).toBeNull()
    expect(r.command.startsWith(`cd '${notes}' && claude "$(cat `)).toBe(true)
    expect(issueHandoffs(db, solo)[0]).toMatchObject({ repo_path: notes, worktree: null })
  })

  it("previews where a fix would open without writing a brief or a hand-off", () => {
    const venture = loadVentures().find((v) => v.id === "app")!
    const id = agentIssue("app", null)
    const agent = previewFix(getIssue(db, id)!, venture, { ...linux, now })
    expect(agent).toMatchObject({ target: "copy", hint: null, repo: null, folders: [api, app] })
    expect(agent.places).toEqual({ [api]: { kind: "new-worktree", repo: "api" }, [app]: { kind: "new-worktree", repo: "app" } })

    const facts = factsToWaiting(computeLanes(repoFolders([app, api]), now).facts)
    const ids = recordIssues(db, { ventureId: "app", now, source: "facts", facts: factsIssueInputs("app", facts), agent: null }).facts
    const dirty = ids[facts.findIndex((f) => f.key.includes(":dirty:"))]!
    const inPlace = previewFix(getIssue(db, dirty)!, venture, { platform: "darwin", pathEnv: "", conduitAppInstalled: true, now })
    expect(inPlace).toMatchObject({ target: "terminal", repo: app, hint: expect.stringContaining("Conduit Settings") })
    expect(inPlace.places[app]).toEqual({ kind: "worktree", repo: "app", worktree: "wt" })

    const solo = agentIssue("solo", null, "Write the launch post")
    const notesOnly = previewFix(getIssue(db, solo)!, loadVentures().find((v) => v.id === "solo")!, { ...linux, now })
    expect(notesOnly).toMatchObject({ repo: notes, places: { [notes]: { kind: "folder", repo: "notes" } } })

    expect(db.prepare("SELECT COUNT(*) FROM handoff").pluck().get()).toBe(0)
  })

  it("retries a failed Conduit open in Terminal on darwin", async () => {
    const id = agentIssue("app", "app")
    const shimDir = join(dir, "bin")
    mkdirSync(shimDir, { recursive: true })
    writeFileSync(join(shimDir, "conduit"), "#!/bin/sh\n# conduit-cli-shim-v2\n")
    const s = fakeSpawn([{ code: 2, stderr: "Conduit is not running" }, { code: 0 }])
    const r = await startFixFor(id, {}, { platform: "darwin", pathEnv: shimDir, conduitAppInstalled: true, spawnFn: s.fn, now })
    expect(s.calls.map((c) => c.cmd)).toEqual([join(shimDir, "conduit"), "osascript"])
    expect(s.calls[0]!.args.slice(0, 5)).toEqual([app, "--agent", "claude", "--worktree", r.worktree])
    expect(r.target).toBe("terminal")
    expect(r.hint).toContain("Conduit is not running")
    expect(issueHandoffs(db, id)[0]!.target).toBe("terminal")
    expect(existsSync(issueHandoffs(db, id)[0]!.brief_path)).toBe(true)
  })

  it("a trusted folder opens the fix as before", async () => {
    const id = agentIssue("app", "api")
    const seen: string[] = []
    const r = await startFixFor(id, {}, { ...linux, now, trusted: (cwd) => (seen.push(cwd), true) })
    expect(seen).toEqual([api])
    expect(r).toMatchObject({ outcome: "opened", target: "copy", repo: api })
    expect(r.worktree).toMatch(/^fix-pick-a-payments-provider-/)
    expect(issueHandoffs(db, id)).toHaveLength(1)
  })

  it("an untrusted folder gets a trust-first open, and no brief or hand-off is written", async () => {
    const id = agentIssue("app", "api")
    const handoffs = join(dir, "orbit", "handoffs")
    const before = existsSync(handoffs) ? readdirSync(handoffs).length : 0
    const untrusted = { trusted: () => false, now }

    const copy = await startFixFor(id, {}, { ...linux, ...untrusted })
    expect(copy).toEqual({ outcome: "trust-first", handoffId: null, target: "copy", command: `cd '${api}' && claude`, hint: null, worktree: null, repo: api })

    const s = fakeSpawn([{ code: 0 }])
    const term = await startFixFor(id, {}, { platform: "darwin", pathEnv: "", conduitAppInstalled: false, spawnFn: s.fn, ...untrusted })
    expect(term).toMatchObject({ outcome: "trust-first", target: "terminal" })
    expect(s.calls[0]!.args[1]).toBe(`tell application "Terminal" to do script "cd '${api}' && claude"`)

    const shimDir = join(dir, "bin")
    mkdirSync(shimDir, { recursive: true })
    writeFileSync(join(shimDir, "conduit"), "#!/bin/sh\n# conduit-cli-shim-v2\n")
    const c = fakeSpawn([{ code: 0 }])
    const cond = await startFixFor(id, {}, { platform: "darwin", pathEnv: shimDir, conduitAppInstalled: true, spawnFn: c.fn, ...untrusted })
    expect(cond).toMatchObject({ outcome: "trust-first", target: "conduit" })
    expect(c.calls[0]!.args).toEqual([api, "--agent", "claude", "--name", "Trust: api"])

    expect(issueHandoffs(db, id)).toEqual([])
    expect(existsSync(handoffs) ? readdirSync(handoffs).length : 0).toBe(before)
  })

  it("an untrusted folder needs no trust-first open when no worktree is made and Conduit is not used", async () => {
    // A facts issue opens in place: plain claude shows the trust dialog itself.
    const [id] = recordIssues(db, {
      ventureId: "app",
      now,
      source: "facts",
      facts: [{ id: "facts:app:api:push", origin: "facts", kind: "push", title: "Push main in api", context: "2 commits.", repo: "api", sources: [] }],
      agent: null,
    }).facts
    const r = await startFixFor(id!, {}, { ...linux, now, trusted: () => false })
    expect(r.outcome).toBe("opened")
  })

  it("an unparseable ~/.claude.json counts as trusted", async () => {
    writeFileSync(join(dir, "home", ".claude.json"), "{ not json")
    try {
      const r = await startFixFor(agentIssue("app", "api"), {}, { ...linux, now })
      expect(r.outcome).toBe("opened")
    } finally {
      rmSync(join(dir, "home", ".claude.json"))
    }
  })

  it("a ~/.claude.json that does not mark the folder trusted gives a trust-first open", async () => {
    writeFileSync(join(dir, "home", ".claude.json"), JSON.stringify({ projects: { [app]: { hasTrustDialogAccepted: true } } }))
    try {
      expect((await startFixFor(agentIssue("app", "api"), {}, { ...linux, now })).outcome).toBe("trust-first")
      expect((await startFixFor(agentIssue("app", "app"), {}, { ...linux, now })).outcome).toBe("opened")
    } finally {
      rmSync(join(dir, "home", ".claude.json"))
    }
  })

  it("previews a trust-first open per folder", () => {
    const id = agentIssue("app", "api")
    const preview = previewFix(getIssue(db, id)!, loadVentures().find((v) => v.id === "app")!, { ...linux, now, trusted: (cwd) => cwd !== api })
    expect(preview.places[api]).toEqual({ kind: "new-worktree", repo: "api", trustFirst: true })
    expect(preview.places[app]).toEqual({ kind: "new-worktree", repo: "app" })
  })

  it("names the Conduit session with the title capped at 200 characters", async () => {
    const id = agentIssue("app", "app", "Decide ".repeat(60))
    const shimDir = join(dir, "bin")
    mkdirSync(shimDir, { recursive: true })
    writeFileSync(join(shimDir, "conduit"), "#!/bin/sh\n# conduit-cli-shim-v2\n")
    const s = fakeSpawn([{ code: 0 }])
    await startFixFor(id, {}, { platform: "darwin", pathEnv: shimDir, conduitAppInstalled: true, spawnFn: s.fn, now })
    const args = s.calls[0]!.args
    const name = args[args.indexOf("--name") + 1]!
    expect(name.startsWith("Fix: Decide Decide")).toBe(true)
    expect(name).toHaveLength("Fix: ".length + 200)
  })
})
