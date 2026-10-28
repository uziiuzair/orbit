import { spawn } from "node:child_process"
import { existsSync, readFileSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { basename, delimiter, join, resolve } from "node:path"
import { loadVentures, type VentureConfig } from "@orbit/attribute"
import { computeLanes, factsIssueId, factsToWaiting, repoFolders, secretValues } from "@orbit/collectors"
import { loadConfig } from "@orbit/daemon/config"
import {
  expandHome,
  getIssue,
  issueDigs,
  issueSightings,
  newRowId,
  open,
  rfc3339,
  saveHandoff,
  type IssueRow,
} from "@orbit/db"
import { handoffSlug, renderHandoff, writeHandoff } from "./handoff.ts"
import type { ValidDig } from "./schema.ts"

// Fix: write a hand-off brief and open a Claude Code session that starts from it, in
// Conduit, in a Terminal window, or as a command to copy. Imported by server actions as
// `@orbit/agent/fix`, so: no run.ts, dig.ts, @orbit/llm or MCP SDK here.

export type ShimVersion = "v2" | "v1" | null
export type OpenTarget = "conduit" | "terminal" | "copy"
export type OpenMode = "auto" | "conduit" | "terminal" | "copy"

export interface OpenPlan {
  target: OpenTarget
  argv: string[] | null
  command: string
  hint: string | null
}

const UPDATE_HINT = "Install or update Conduit's command line tool in Conduit Settings to open fixes there."
export const OPEN_TIMEOUT_MS = 10_000

function readText(p: string): string | null {
  try {
    return statSync(p).isFile() ? readFileSync(p, "utf8") : null
  } catch {
    return null
  }
}

/** The first `conduit` on PATH, and which shim it is by its marker; null version means not ours. */
export function findConduitShim(
  pathEnv: string,
  read: (p: string) => string | null = readText,
): { path: string; version: ShimVersion } | null {
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue
    const path = join(dir, "conduit")
    const text = read(path)
    if (text === null) continue
    const version = text.includes("conduit-cli-shim-v2") ? "v2" : text.includes("conduit-cli-shim-v1") ? "v1" : null
    return { path, version }
  }
  return null
}

/** POSIX shell single-quoting: close, escaped quote, reopen. */
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

/** Text inside an AppleScript string literal. */
const appleString = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')

export function planOpen(input: {
  mode: OpenMode
  platform: NodeJS.Platform
  shim: { path: string; version: ShimVersion } | null
  conduitAppInstalled: boolean
  repoPath: string
  cwd: string
  slug: string | null
  name: string
  briefPath: string
}): OpenPlan {
  const { mode, platform, shim, cwd, slug, name, briefPath } = input
  // The brief's text never enters the command, only its path.
  const command = `cd ${q(cwd)} && claude ${slug ? `--worktree ${q(slug)} ` : ""}"$(cat ${q(briefPath)})"`
  const wantsConduit = mode === "auto" || mode === "conduit"

  if (wantsConduit && shim?.version === "v2") {
    const argv = [shim.path, cwd, "--agent", "claude", ...(slug ? ["--worktree", slug] : []), "--name", name, "--prompt-file", briefPath]
    return { target: "conduit", argv, command, hint: null }
  }

  // Conduit is there but its command is old or missing: say how to get it, quietly.
  const hint = wantsConduit && (shim?.version === "v1" || input.conduitAppInstalled) ? UPDATE_HINT : null
  if (mode !== "copy" && platform === "darwin") {
    const argv = [
      "osascript",
      "-e",
      `tell application "Terminal" to do script "${appleString(command)}"`,
      "-e",
      'tell application "Terminal" to activate',
    ]
    return { target: "terminal", argv, command, hint }
  }
  return { target: "copy", argv: null, command, hint }
}

/**
 * Run a plan's argv, detached, and wait for it to exit: osascript once Terminal has the
 * window, the Conduit shim once the app has opened the session. A copy plan runs nothing.
 */
export async function executeOpen(plan: OpenPlan, spawnFn: typeof spawn = spawn): Promise<{ ok: boolean; error?: string }> {
  if (!plan.argv) return { ok: true }
  const [cmd, ...args] = plan.argv as [string, ...string[]]
  return new Promise((done) => {
    let settled = false
    let stderr = ""
    const finish = (r: { ok: boolean; error?: string }) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      done(r)
    }
    let child: ReturnType<typeof spawn>
    try {
      child = spawnFn(cmd, args, { detached: true, stdio: ["ignore", "ignore", "pipe"] })
    } catch (e) {
      done({ ok: false, error: (e as Error).message })
      return
    }
    const timer = setTimeout(() => {
      child.kill()
      finish({ ok: false, error: `${basename(cmd)} did not finish within ${OPEN_TIMEOUT_MS / 1000} s` })
    }, OPEN_TIMEOUT_MS)
    child.unref()
    child.stderr?.on("data", (d: Buffer) => {
      stderr += d.toString("utf8")
    })
    child.on("error", (e: Error) => finish({ ok: false, error: e.message }))
    child.on("close", (code: number | null) => {
      if (code === 0) finish({ ok: true })
      else finish({ ok: false, error: stderr.trim().split("\n")[0] || `${basename(cmd)} exited with code ${code}` })
    })
  })
}

/**
 * A Fix or Dig refused for a reason the panel acts on: "pick-folder" shows the folder
 * picker, "unknown-issue" asks for a refresh. The code travels in a server action's
 * result, since production builds hide a thrown error's message from the browser.
 */
export class IssueRefusal extends Error {
  constructor(
    readonly code: "pick-folder" | "unknown-issue",
    message: string,
  ) {
    super(message)
    this.name = "IssueRefusal"
  }
}

export const UNKNOWN_ISSUE = "That issue is no longer known to Orbit. Refresh the page."

export interface FixDeps {
  spawnFn?: typeof spawn
  platform?: NodeJS.Platform
  pathEnv?: string
  readFile?: (p: string) => string | null
  conduitAppInstalled?: boolean
  now?: Date
}

/** The folders a Fix can open in: the venture's git repos plus any literal folder that exists. */
export function ventureFolders(venture: VentureConfig): string[] {
  const out = new Set(repoFolders(venture.folders))
  for (const g of venture.folders) {
    if (g.includes("*")) continue
    const abs = expandHome(g)
    try {
      if (statSync(abs).isDirectory()) out.add(abs)
    } catch {
      // gone from disk: not a choice
    }
  }
  return [...out].sort()
}

function chooseFolder(issue: IssueRow, venture: VentureConfig, repoPath: string | undefined): string {
  const folders = ventureFolders(venture)
  if (repoPath !== undefined) {
    const want = resolve(expandHome(repoPath))
    const hit = folders.find((f) => resolve(f) === want)
    if (!hit) throw new Error(`That folder is not one of ${venture.name}'s folders.`)
    return hit
  }
  if (issue.repo !== null) {
    // issue.repo is a folder name; two folders with that name leave it unknown
    const named = folders.filter((f) => basename(f) === issue.repo)
    if (named.length === 1) return named[0]!
  }
  if (folders.length === 1) return folders[0]!
  throw new IssueRefusal("pick-folder", "Pick a folder for this fix.")
}

/** Where a facts issue opens: the worktree it is about, or the repo's main checkout. */
export function factsCwd(issue: IssueRow, venture: VentureConfig, repo: string, now: Date): string {
  const items = factsToWaiting(computeLanes(repoFolders(venture.folders), now).facts)
  const item = items.find((i) => factsIssueId(venture.id, i.key) === issue.id)
  return item?.worktree ?? repo
}

const conduitApp = () =>
  existsSync("/Applications/Conduit.app") || existsSync(join(homedir(), "Applications", "Conduit.app"))

/** Where a Fix would open, worked out without writing a brief or a hand-off row. */
export interface FixPreview {
  target: OpenTarget
  hint: string | null
  /** The venture's folders a Fix can open in. */
  folders: string[]
  /** The folder the Fix opens in; null when the founder has to pick one. */
  repo: string | null
  /** Per folder: where the session lands there. */
  places: Record<string, FixPlace>
}

export type FixPlace =
  | { kind: "new-worktree"; repo: string }
  | { kind: "main"; repo: string }
  | { kind: "worktree"; repo: string; worktree: string }
  | { kind: "folder"; repo: string }

/**
 * The same decisions startFixFor makes, for the Fix panel's sentence: which folder,
 * whether the session gets a new worktree or runs in place, and where it opens. The
 * target is planned with stand-in paths, since only the target and hint are wanted.
 */
export function previewFix(issue: IssueRow, venture: VentureConfig, deps: FixDeps = {}): FixPreview {
  const now = deps.now ?? new Date()
  const folders = ventureFolders(venture)
  let repo: string | null
  try {
    repo = chooseFolder(issue, venture, undefined)
  } catch {
    repo = null
  }
  const places: Record<string, FixPlace> = {}
  for (const f of folders) {
    const name = basename(f)
    if (issue.origin === "facts") {
      const cwd = factsCwd(issue, venture, f, now)
      places[f] = cwd === f ? { kind: "main", repo: name } : { kind: "worktree", repo: name, worktree: basename(cwd) }
    } else {
      places[f] = existsSync(join(f, ".git")) ? { kind: "new-worktree", repo: name } : { kind: "folder", repo: name }
    }
  }
  const plan = planOpen({
    mode: loadConfig().fix.open,
    platform: deps.platform ?? process.platform,
    shim: findConduitShim(deps.pathEnv ?? process.env.PATH ?? "", deps.readFile),
    conduitAppInstalled: deps.conduitAppInstalled ?? conduitApp(),
    repoPath: repo ?? "",
    cwd: repo ?? "",
    slug: null,
    name: "",
    briefPath: "",
  })
  return { target: plan.target, hint: plan.hint, folders, repo, places }
}

export async function startFixFor(
  issueId: string,
  opts: { repoPath?: string },
  deps: FixDeps = {},
): Promise<{ handoffId: string; target: OpenTarget; command: string; hint: string | null; worktree: string | null }> {
  const now = deps.now ?? new Date()
  const platform = deps.platform ?? process.platform
  const db = open()
  try {
    const issue = getIssue(db, issueId)
    if (!issue) throw new IssueRefusal("unknown-issue", UNKNOWN_ISSUE)
    const venture = loadVentures().find((v) => v.id === issue.venture_id)
    if (!venture) throw new Error("That issue's venture is no longer in ventures.yml.")

    const repo = chooseFolder(issue, venture, opts.repoPath)
    const inPlace = issue.origin === "facts"
    const handoffId = newRowId()
    const cwd = inPlace ? factsCwd(issue, venture, repo, now) : repo
    const slug = inPlace || !existsSync(join(repo, ".git")) ? null : handoffSlug(issue.title, handoffId)

    const sightings = issueSightings(db, issue.id)
    const latestDig = issueDigs(db, issue.id)[0] ?? null
    const brief = renderHandoff(
      {
        venture: { id: venture.id, name: venture.name },
        issue,
        context: sightings[0]?.context ?? "",
        sightings,
        dig: latestDig ? (JSON.parse(latestDig.valid_json) as ValidDig) : null,
        digAt: latestDig?.created_at ?? null,
        repoPath: repo,
        inPlace,
        now,
      },
      secretValues(),
    )
    const briefPath = writeHandoff(handoffId, brief)

    const base = {
      platform,
      repoPath: repo,
      cwd,
      slug,
      name: `Fix: ${issue.title.replace(/\s+/g, " ").trim()}`,
      briefPath,
    }
    let plan = planOpen({
      ...base,
      mode: loadConfig().fix.open,
      shim: findConduitShim(deps.pathEnv ?? process.env.PATH ?? "", deps.readFile),
      conduitAppInstalled: deps.conduitAppInstalled ?? conduitApp(),
    })
    let result = await executeOpen(plan, deps.spawnFn)
    if (!result.ok && plan.target === "conduit") {
      const why = `Conduit did not open the fix: ${result.error}`
      plan = { ...planOpen({ ...base, mode: "terminal", shim: null, conduitAppInstalled: false }), hint: why }
      result = await executeOpen(plan, deps.spawnFn)
    }
    if (!result.ok && plan.target === "terminal") {
      plan = { target: "copy", argv: null, command: plan.command, hint: `Terminal did not open the fix: ${result.error}` }
    }

    saveHandoff(db, {
      id: handoffId,
      issue_id: issue.id,
      created_at: rfc3339(now),
      target: plan.target,
      repo_path: repo,
      worktree: slug,
      brief_path: briefPath,
    })
    return { handoffId, target: plan.target, command: plan.command, hint: plan.hint, worktree: slug }
  } finally {
    db.close()
  }
}
