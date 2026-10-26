import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { ALLOWED, checkCommand, type Verdict } from "./policy.ts"

// Layout, built fresh in mkdtemp dirs:
//   root/repo           a git repo, the agent's cwd
//   root/repo/src/a.ts  an ordinary file
//   root/repo/escape    symlink to outside/inner (a directory outside every root)
//   root/repo/leak      symlink to outside/secret.txt
//   other/notes.md      a second allowed root
//   outside/secret.txt  never reachable
let base: string
let root: string
let repo: string
let other: string
let outside: string
let roots: string[]

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "orbit-proxy-")))
  root = join(base, "root")
  repo = join(root, "repo")
  other = join(base, "other")
  outside = join(base, "outside")
  mkdirSync(join(repo, "src"), { recursive: true })
  mkdirSync(other)
  mkdirSync(join(outside, "inner"), { recursive: true })
  execFileSync("git", ["init", "-q", repo], { stdio: "ignore" })
  writeFileSync(join(repo, "src", "a.ts"), "export const a = 1\n")
  writeFileSync(join(other, "notes.md"), "# notes\n")
  writeFileSync(join(outside, "secret.txt"), "secret\n")
  symlinkSync(join(outside, "inner"), join(repo, "escape"))
  symlinkSync(join(outside, "secret.txt"), join(repo, "leak"))
  roots = [root, other]
})

afterAll(() => {
  rmSync(base, { recursive: true, force: true })
})

const check = (argv: string[], cwd = repo): Verdict => checkCommand(argv, cwd, roots)

function refused(argv: string[], cwd = repo): string {
  const v = check(argv, cwd)
  if (v.ok) throw new Error(`expected refusal for ${JSON.stringify(argv)}, got ${JSON.stringify(v.argv)}`)
  expect(v.reason.length).toBeGreaterThan(10)
  return v.reason
}

function allowed(argv: string[], cwd = repo): string[] {
  const v = check(argv, cwd)
  if (!v.ok) throw new Error(`expected ${JSON.stringify(argv)} to be allowed, refused: ${v.reason}`)
  return v.argv
}

const GIT_PREFIX = ["git", "-c", "core.fsmonitor=false", "-c", "core.pager=cat", "-c", "log.showSignature=false"]

describe("git normalisation", () => {
  it("adds Orbit's config before the subcommand and diff guards after log", () => {
    expect(allowed(["git", "log", "--oneline", "-20"])).toEqual([
      "git", "-c", "core.fsmonitor=false", "-c", "core.pager=cat", "-c", "log.showSignature=false",
      "log", "--no-ext-diff", "--no-textconv", "--oneline", "-20",
    ])
  })

  it("adds the diff guards to show and diff", () => {
    expect(allowed(["git", "show", "HEAD"])).toEqual([...GIT_PREFIX, "show", "--no-ext-diff", "--no-textconv", "HEAD"])
    expect(allowed(["git", "diff", "main..feat", "--stat"])).toEqual([...GIT_PREFIX, "diff", "--no-ext-diff", "--no-textconv", "main..feat", "--stat"])
  })

  it("adds --no-textconv to blame, which runs textconv filters by default", () => {
    expect(allowed(["git", "blame", "src/a.ts"])).toEqual([...GIT_PREFIX, "blame", "--no-textconv", "src/a.ts"])
  })

  it("adds nothing after subcommands that never diff", () => {
    expect(allowed(["git", "status", "--short"])).toEqual([...GIT_PREFIX, "status", "--short"])
    expect(allowed(["git", "rev-parse", "HEAD~3"])).toEqual([...GIT_PREFIX, "rev-parse", "HEAD~3"])
  })

  it("keeps the words of a two-word subcommand", () => {
    expect(allowed(["git", "worktree", "list", "--porcelain"])).toEqual([...GIT_PREFIX, "worktree", "list", "--porcelain"])
    expect(allowed(["git", "reflog", "show", "main"])).toEqual([...GIT_PREFIX, "reflog", "show", "main"])
  })

  it("keeps an agent -C inside the roots after Orbit's flags", () => {
    expect(allowed(["git", "-C", "src", "status"])).toEqual([...GIT_PREFIX, "-C", "src", "status"])
  })
})

describe("repo config log.showSignature", () => {
  // A repo whose config says log.showSignature=true and whose gpg.program is a fake that
  // leaves a marker file. Running Orbit's normalised argv must never create the marker.
  let sig: string
  let marker: string

  beforeAll(() => {
    sig = join(root, "signed")
    marker = join(base, "gpg-ran")
    const fake = join(base, "fake-gpg.sh")
    writeFileSync(
      fake,
      `#!/bin/sh\ntouch "${marker}"\ncat >/dev/null\necho "[GNUPG:] SIG_CREATED D 1 8 00 0 X" >&2\n` +
        `printf -- "-----BEGIN PGP SIGNATURE-----\\n\\nx\\n-----END PGP SIGNATURE-----\\n"\n`,
    )
    chmodSync(fake, 0o755)
    const g = (...a: string[]) => execFileSync("git", ["-C", sig, ...a], { stdio: "ignore" })
    execFileSync("git", ["init", "-q", sig], { stdio: "ignore" })
    g("config", "user.name", "T")
    g("config", "user.email", "t@test")
    g("config", "gpg.program", fake)
    g("config", "user.signingkey", "x")
    g("commit", "-q", "--allow-empty", "-S", "-m", "signed")
    g("config", "log.showSignature", "true")
    rmSync(marker, { force: true })
  })

  const run = (argv: string[]) => {
    rmSync(marker, { force: true })
    execFileSync(argv[0]!, argv.slice(1), { cwd: sig, stdio: "ignore" })
    return existsSync(marker)
  }

  it("runs gpg without Orbit's prefix, proving the fixture works", () => {
    expect(run(["git", "log", "-1"])).toBe(true)
  })

  it.each([[["git", "log", "-1"]], [["git", "show", "HEAD"]]])("does not run gpg for %j", (argv) => {
    expect(run(allowed(argv, sig))).toBe(false)
  })
})

describe("git subcommands and options that are allowed", () => {
  it.each([
    [["git", "log", "--since=2 weeks ago", "--format=%h %s", "-n", "20"]],
    [["git", "log", "--since", "2 weeks ago", "main..feat"]],
    [["git", "log", "HEAD~3", "a1b2c3d", "--stat", "--", "src"]],
    [["git", "log", "-p", "-S", "needle", "--author=Uzair"]],
    [["git", "branch", "-a", "-vv"]],
    [["git", "branch", "--merged", "main"]],
    [["git", "branch", "--list", "feat/*"]],
    [["git", "worktree", "list", "--porcelain"]],
    [["git", "rev-list", "--count", "main..HEAD"]],
    [["git", "merge-base", "main", "feat"]],
    [["git", "for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/heads/"]],
    [["git", "ls-files", "-z"]],
    [["git", "shortlog", "-sn", "HEAD"]],
    [["git", "describe", "--tags", "--always"]],
    [["git", "tag", "--list", "v*"]],
    [["git", "tag", "-l"]],
    [["git", "reflog", "-10"]],
    [["git", "reflog", "show", "main"]],
  ])("allows %j", (argv) => {
    allowed(argv)
  })
})

describe("git refusals", () => {
  it.each([
    "push", "commit", "checkout", "config", "fetch", "pull", "gc", "submodule", "my-alias", "grep", "format-patch",
  ])("refuses the subcommand %s", (sub) => {
    expect(refused(["git", sub])).toMatch(/not allowed/)
  })

  it("refuses git with no subcommand", () => {
    expect(refused(["git"])).toMatch(/subcommand/)
  })

  it.each([
    [["git", "worktree", "add", "../x"]],
    [["git", "worktree", "remove", "x"]],
    [["git", "worktree", "prune"]],
    [["git", "worktree"]],
  ])("refuses worktree other than list: %j", (argv) => {
    expect(refused(argv)).toMatch(/worktree/)
  })

  it.each([
    [["git", "tag"]],
    [["git", "tag", "v1"]],
    [["git", "tag", "-d", "v1"]],
  ])("refuses tag without --list: %j", (argv) => {
    refused(argv)
  })

  it.each([
    [["git", "branch", "-d", "x"]],
    [["git", "branch", "-D", "x"]],
    [["git", "branch", "-m", "x", "y"]],
    [["git", "branch", "-c", "x", "y"]],
    [["git", "branch", "--set-upstream-to=origin/x"]],
    [["git", "branch", "new-branch"]],
  ])("refuses branch writes: %j", (argv) => {
    refused(argv)
  })

  it.each([
    [["git", "reflog", "expire", "--all"]],
    [["git", "reflog", "delete", "HEAD@{1}"]],
  ])("refuses reflog writes: %j", (argv) => {
    refused(argv)
  })

  it.each([
    [["git", "-c", "core.pager=sh", "log"]],
    [["git", "--config-env=core.pager=X", "log"]],
    [["git", "--exec-path=/tmp", "log"]],
    [["git", "--git-dir=/tmp/x", "log"]],
    [["git", "--work-tree=/tmp", "status"]],
    [["git", "--paginate", "log"]],
    [["git", "-p", "log"]],
  ])("refuses agent-supplied global option %j", (argv) => {
    expect(refused(argv)).toMatch(/global option/)
  })

  it("refuses -C pointing outside the roots", () => {
    expect(refused(["git", "-C", outside, "log"])).toMatch(/outside/)
    expect(refused(["git", "-C", "escape", "log"])).toMatch(/outside/)
  })

  it.each([
    [["git", "log", "--output=/tmp/x"]],
    [["git", "log", "--output", "x"]],
    [["git", "diff", "-o", "x"]],
    [["git", "show", "-o", "x"]],
    [["git", "log", "-o", "x"]],
    [["git", "log", "--ext-diff"]],
    [["git", "diff", "--textconv"]],
    [["git", "show", "--show-signature"]],
    [["git", "ls-files", "--open-files-in-pager"]],
    [["git", "log", "--upload-pack=x"]],
    [["git", "blame", "--contents", "x", "src/a.ts"]],
    [["git", "diff", "--no-index", "a", "b"]],
  ])("refuses option %j", (argv) => {
    expect(refused(argv)).toMatch(/not allowed/)
  })

  it("refuses format placeholders that make git run gpg", () => {
    expect(refused(["git", "log", "--format=%h %G?"])).toMatch(/gpg/)
    expect(refused(["git", "for-each-ref", "--format=%(signature)"])).toMatch(/gpg/)
  })

  it("refuses an option value that looks like another option", () => {
    refused(["git", "log", "--date", "--output=x"])
    refused(["head", "-n", "--x", "src/a.ts"])
  })

  it("treats everything after -- as a path", () => {
    expect(refused(["git", "log", "--", "../../etc/passwd"])).toMatch(/outside/)
    expect(refused(["git", "log", "--", outside])).toMatch(/outside/)
  })

  it("refuses git where the repository is not inside the roots", () => {
    expect(refused(["git", "status"], other)).toMatch(/repository/)
  })
})

describe("programs", () => {
  it.each(["rm", "curl", "node", "sh", "bash", "python3", "npm", "toString", "__proto__"])("refuses %s", (prog) => {
    expect(refused([prog, "x"])).toMatch(/not an allowed program/)
  })

  it("refuses an absolute path to an allowed program", () => {
    expect(refused(["/bin/ls"])).toMatch(/by name/)
    expect(refused(["./ls"])).toMatch(/by name/)
  })

  it("refuses an empty argv", () => {
    expect(refused([])).toMatch(/empty/)
  })

  it("refuses NUL bytes in arguments", () => {
    refused(["cat", "src/a.ts\0x"])
  })

  it("lists git's subcommands in ALLOWED", () => {
    expect(ALLOWED.git?.subcommands).toContain("log")
    expect(Object.keys(ALLOWED).sort()).toEqual(["cat", "du", "file", "find", "git", "grep", "head", "ls", "rg", "stat", "tail", "wc"])
  })

  it.each([
    [["ls", "-la", "src"]],
    [["cat", "-n", "src/a.ts"]],
    [["head", "-n", "20", "src/a.ts"]],
    [["head", "-20", "src/a.ts"]],
    [["tail", "-n", "+5", "src/a.ts"]],
    [["wc", "-l", "src/a.ts"]],
    [["file", "src/a.ts"]],
    [["stat", "-f", "%z %N", "src/a.ts"]],
    [["du", "-sh", "src"]],
    [["find", ".", "-name", "*.md", "-mtime", "-2", "-type", "f"]],
    [["find", "src", "(", "-name", "*.ts", "-o", "-name", "*.md", ")", "-print"]],
    [["rg", "-n", "-e", "/etc/passwd", "src"]],
    [["rg", "TODO", "-g", "*.ts"]],
    [["grep", "-rn", "../../etc", "src"]],
    [["grep", "-e", "-v", "src/a.ts"]],
  ])("allows %j", (argv) => {
    allowed(argv)
  })

  it("adds --no-config to rg so no config file can add options", () => {
    expect(allowed(["rg", "TODO"])).toEqual(["rg", "--no-config", "TODO"])
  })

  it("leaves other programs' argv unchanged", () => {
    expect(allowed(["ls", "-la", "src"])).toEqual(["ls", "-la", "src"])
  })

  it.each(["-exec", "-execdir", "-ok", "-okdir", "-delete", "-fprint", "-fprint0", "-fprintf", "-fls", "-follow"])(
    "find refuses %s",
    (pred) => {
      expect(refused(["find", ".", pred, "x", ";"])).toMatch(/not allowed/)
    },
  )

  it("find refuses -L, which follows symlinks out of the root", () => {
    refused(["find", "-L", "."])
  })

  it("find refuses a stray path after the expression", () => {
    refused(["find", ".", "-name", "x", outside])
  })

  it.each([
    [["rg", "--pre", "sh", "x"]],
    [["rg", "--pre-glob", "*", "x"]],
    [["rg", "-z", "x"]],
    [["rg", "--search-zip", "x"]],
    [["rg", "-L", "x"]],
    [["rg", "--follow", "x"]],
  ])("rg refuses %j", (argv) => {
    expect(refused(argv)).toMatch(/not allowed/)
  })

  it.each([
    [["grep", "-R", "x", "."]],
    [["grep", "-Z", "x", "src/a.ts"]],
    [["grep", "-S", "-r", "x"]],
    [["tail", "-f", "src/a.ts"]],
    [["file", "-C", "-m", "x"]],
    [["file", "-z", "src/a.ts"]],
    [["du", "-L", "src"]],
    [["ls", "-L", "escape"]],
  ])("refuses unsafe flag %j", (argv) => {
    expect(refused(argv)).toMatch(/not allowed/)
  })

  it("refuses options after file arguments for tools that stop parsing at the first file", () => {
    expect(refused(["ls", "src", "-l"])).toMatch(/before/)
  })

  it("refuses the shell-looking argv, since no shell ever sees it", () => {
    refused(["ls", ";", "rm", "-rf", "/"])
  })
})

describe("paths", () => {
  it("refuses a cwd outside every root", () => {
    expect(refused(["ls"], outside)).toMatch(/cwd/)
  })

  it("refuses a cwd that is a symlink out of the root", () => {
    expect(refused(["ls"], join(repo, "escape"))).toMatch(/cwd/)
  })

  it("refuses a relative cwd", () => {
    expect(refused(["ls"], "repo")).toMatch(/cwd/)
  })

  it.each([
    [["cat", "../../etc/passwd"]],
    [["cat", "~/.ssh/id_rsa"]],
    [["cat", "/etc/hosts"]],
    [["ls", "/"]],
    [["rg", "x", "/etc"]],
    [["rg", "--files", "/etc"]],
    [["grep", "-e", "x", "/etc/hosts"]],
    [["find", "/etc", "-name", "x"]],
    [["head", "../../../outside/secret.txt"]],
  ])("refuses a path outside the roots: %j", (argv) => {
    refused(argv)
  })

  it("refuses symlinks inside a root that point outside it", () => {
    expect(refused(["cat", "leak"])).toMatch(/outside/)
    expect(refused(["ls", "escape"])).toMatch(/outside/)
    expect(refused(["cat", "escape/../secret.txt"])).toMatch(/outside/)
    expect(refused(["find", "escape"])).toMatch(/outside/)
  })

  it("allows paths inside any root", () => {
    allowed(["cat", join(other, "notes.md")])
    allowed(["cat", join(repo, "src", "a.ts")])
    allowed(["ls", "../../other"])
    allowed(["ls", "src/not-yet-there"])
  })

  it("checks path-valued options, such as grep -f", () => {
    refused(["grep", "-f", "/etc/hosts", "src"])
    allowed(["grep", "-f", "src/a.ts", "src"])
  })
})

describe("allowlist override", () => {
  it("lets a caller add a program, still contained", () => {
    const extra = { ...ALLOWED, sleep: {} }
    expect(checkCommand(["sleep", "5"], repo, roots, extra)).toEqual({ ok: true, argv: ["sleep", "5"] })
    expect(checkCommand(["sleep", "/etc/hosts"], repo, roots, extra).ok).toBe(false)
    expect(checkCommand(["sleep", "5"], repo, roots).ok).toBe(false)
  })

  it("refuses a production program the override leaves out", () => {
    expect(checkCommand(["ls"], repo, roots, { cat: {} }).ok).toBe(false)
  })
})
