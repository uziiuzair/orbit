import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join } from "node:path"
import { expandHome, getSyncState, ingestEvents, outDir, rfc3339, setSyncState } from "@orbit/db"
import { globMatcher } from "@orbit/attribute"
import type { CollectResult, ParsedEvents, RunContext } from "./types.ts"

/**
 * Local git, the code lane's ground truth (docs/04). One source per repo
 * folder. Worktrees are not enumerated separately: `git log --all` from the
 * main checkout already walks their branches, and a second source for the
 * same object store would ledger every commit twice under two source names.
 * Every author's commits are read, so a teammate's work counts as activity;
 * the founder's carry actor "me", a teammate's their name, and bots are skipped.
 */

const US = "\x1f"
const RS = "\x1e"
const FORMAT = ["%H", "%an", "%ae", "%aI", "%cI", "%s", "%b"].join("%x1f") + "%x1e"

export function repoFolders(globs: string[]): string[] {
  const out = new Set<string>()
  for (const g of globs) {
    const abs = expandHome(g)
    const parent = dirname(abs)
    if (!abs.includes("*")) {
      if (isRepo(abs)) out.add(abs)
      continue
    }
    if (!existsSync(parent)) continue
    const match = globMatcher(g)
    for (const name of readdirSync(parent)) {
      const p = join(parent, name)
      if (match(p) && isRepo(p)) out.add(p)
    }
  }
  return [...out].sort()
}

/** A main checkout has a .git directory; a worktree or submodule has a .git file. */
function isRepo(p: string): boolean {
  try {
    return statSync(join(p, ".git")).isDirectory()
  } catch {
    return false
  }
}

export function sourceFor(folder: string): string {
  const home = homedir()
  return "git://" + (folder.startsWith(home + "/") ? "~" + folder.slice(home.length) : folder)
}

/** Dependabot, Renovate and the like: `[bot]` in the name or the noreply address. */
const isBot = (name: string, email: string) => /\[bot\]/i.test(name) || /\[bot\]/i.test(email)

/**
 * `me` is the repo's own git identity (user.name, user.email): a commit matching
 * either is the founder's. With no identity configured every commit is "me", as
 * before teammates were read.
 */
export function parseGitLog(folder: string, stdout: string, me: string[] = []): ParsedEvents {
  const source = sourceFor(folder)
  const mine = new Set(me.map((m) => m.toLowerCase()))
  return stdout
    .split(RS)
    .map((r) => r.replace(/^\n+/, ""))
    .filter((r) => r.length > 0)
    .flatMap((r) => {
      const [sha, author_name, author_email, authored_at, committed_at, subject, body] = r.split(US)
      if (!sha || !authored_at) throw new Error(`git log record without sha/date in ${folder}`)
      const name = author_name ?? ""
      const email = author_email ?? ""
      if (isBot(name, email)) return []
      const isMe = mine.size === 0 || mine.has(name.toLowerCase()) || mine.has(email.toLowerCase())
      const b = (body ?? "").trim()
      return {
        source,
        source_ref: sha,
        type: "git.commit",
        ts: rfc3339(new Date(authored_at)),
        actor: isMe ? "me" : name || email,
        subject: folder,
        title: subject ?? "",
        body: b || null,
        payload: { sha, author_name, author_email, authored_at, committed_at, subject, body: b, repo: basename(folder) },
      }
    })
}

function git(folder: string, args: string[]): string {
  return execFileSync("git", ["-C", folder, ...args], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  })
}

function identity(folder: string): string[] {
  const read = (k: string) => {
    try {
      return git(folder, ["config", k]).trim()
    } catch {
      return ""
    }
  }
  return [read("user.name"), read("user.email")].filter(Boolean)
}

export function collectGit(ctx: RunContext): CollectResult {
  const res: CollectResult = { provider: "git", sources: 0, inserted: 0, updated: 0, status: "ok", errors: [] }
  const dir = outDir(ctx.date)
  mkdirSync(dir, { recursive: true })

  for (const v of ctx.ventures) {
    const raw: Array<{ folder: string; since: string | null; stdout: string }> = []
    const parsed: ParsedEvents = []
    for (const folder of repoFolders(v.folders)) {
      res.sources++
      const source = sourceFor(folder)
      const state = getSyncState(ctx.db, source)
      // A day of overlap: --since is by committer date and clocks drift. The
      // ledger's (source, source_ref) key makes the re-read free.
      const since = state?.cursor
        ? new Date(new Date(state.cursor).getTime() - 86_400_000).toISOString()
        : null
      try {
        const me = identity(folder)
        let stdout = ""
        try {
          stdout = git(folder, [
            "log",
            "--all",
            ...(since ? [`--since=${since}`] : []),
            `--pretty=format:${FORMAT}`,
          ])
        } catch (e) {
          // A repo with no commits yet is empty, not broken.
          if (!/does not have any commits|bad default revision/.test(String((e as { stderr?: string }).stderr))) throw e
        }
        raw.push({ folder, since, stdout })
        const events = parseGitLog(folder, stdout, me)
        parsed.push(...events)
        const newest = events.reduce<string | null>((m, e) => {
          const c = (e.payload as { committed_at: string }).committed_at
          return !m || c > m ? c : m
        }, state?.cursor ?? null)
        setSyncState(ctx.db, { source, cursor: newest, last_run_at: rfc3339(), last_status: "ok", last_error: null })
      } catch (e) {
        const msg = `${folder}: ${(e as Error).message.split("\n")[0]}`
        res.errors.push(msg)
        res.status = "partial"
        setSyncState(ctx.db, {
          source,
          cursor: state?.cursor ?? null,
          last_run_at: rfc3339(),
          last_status: "failed",
          last_error: msg,
        })
      }
    }
    // Nothing new: no raw file to keep and nothing to parse. The live collect
    // runs every minute, and an empty file per venture per minute is noise.
    if (raw.every((r) => r.stdout === "")) continue
    // Raw first, then parse into the ledger: a bad run stays inspectable.
    writeFileSync(join(dir, `git-${v.id}.json`), JSON.stringify(raw, null, 2))
    const r = ingestEvents(ctx.db, parsed)
    res.inserted += r.inserted
    res.updated += r.updated
    ctx.log("git collected", { venture: v.id, repos: raw.length, ...r })
  }
  return res
}
