import { execFileSync } from "node:child_process"
import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, resolve, sep } from "node:path"

// The command policy is the safety boundary between a model-driven agent and the
// founder's machine. It answers one question: is this argv provably read-only and
// contained in the allowed folders? Everything here is an allowlist. A program,
// subcommand or option that is not named below is refused, because the cost of a
// refused read is one retry while the cost of a wrong allow is unbounded.
//
// Commands are spawned with execFile, never a shell, so `;`, pipes, globs and `$()`
// mean nothing. What remains dangerous is the programs themselves: options that
// execute helpers or write files, and arguments that name files outside the roots.
//
// The option tables target what Orbit actually runs: git, ripgrep, and the macOS
// (BSD) userland. Where GNU tools read an option differently, the table picks the
// reading that is safe under both, noted beside it.

export type Verdict = { ok: true; argv: string[] /* normalised, Orbit flags added */ } | { ok: false; reason: string }

const GIT_SUBCOMMANDS = [
  "log", "show", "status", "branch", "worktree", "diff", "rev-list", "rev-parse", "merge-base",
  "for-each-ref", "ls-files", "blame", "shortlog", "describe", "tag", "reflog",
]

// Frozen so no other module can widen the production allowlist at runtime.
export const ALLOWED: Record<string, { subcommands?: string[] }> = Object.freeze({
  git: Object.freeze({ subcommands: Object.freeze(GIT_SUBCOMMANDS) as string[] }),
  ls: {},
  cat: {},
  head: {},
  tail: {},
  wc: {},
  file: {},
  stat: {},
  find: {},
  rg: {},
  grep: {},
  du: {},
})

class Refusal extends Error {}

function refuse(reason: string): never {
  throw new Refusal(reason)
}

type Ctx = { roots: string[]; base: string }

export function checkCommand(
  argv: string[],
  cwd: string,
  roots: string[],
  allowed: Record<string, { subcommands?: string[] }> = ALLOWED,
): Verdict {
  try {
    return { ok: true, argv: check(argv, cwd, roots, allowed) }
  } catch (e) {
    if (e instanceof Refusal) return { ok: false, reason: e.message }
    // Anything unexpected (an fs error we did not foresee) is a refusal, never an allow.
    return { ok: false, reason: `could not verify this command (${e instanceof Error ? e.message : String(e)}), so it was refused` }
  }
}

function check(argv: string[], cwd: string, roots: string[], allowed: Record<string, { subcommands?: string[] }>): string[] {
  if (!Array.isArray(argv) || argv.length === 0) refuse("argv is empty: pass the program and its arguments, for example [\"git\", \"status\"]")
  for (const a of argv) {
    if (typeof a !== "string") refuse("every argv element must be a string")
    if (a.includes("\0")) refuse("arguments may not contain NUL bytes")
  }
  const [prog, ...args] = argv as [string, ...string[]]
  const names = Object.keys(allowed).join(", ")
  if (prog.includes("/")) refuse(`run programs by name, not by path: use "${prog.split("/").pop()}" if it is one of: ${names}`)
  if (!Object.hasOwn(allowed, prog)) refuse(`"${prog}" is not an allowed program. Allowed: ${names}. Commands run without a shell, read-only`)

  const realRoots = roots
    .filter((r) => typeof r === "string" && isAbsolute(r))
    .flatMap((r) => {
      try {
        return [realpathSync.native(r)]
      } catch {
        return []
      }
    })
  if (realRoots.length === 0) refuse("no allowed folders exist for this run")

  if (typeof cwd !== "string" || !isAbsolute(cwd)) refuse(`cwd must be an absolute path inside the venture's folders, got "${cwd}"`)
  let base: string
  try {
    base = realpathSync.native(cwd)
  } catch {
    refuse(`cwd "${cwd}" does not exist`)
  }
  if (!statSync(base).isDirectory()) refuse(`cwd "${cwd}" is not a directory`)
  if (!contained(base, realRoots)) refuse(`cwd "${cwd}" is outside the venture's folders: ${realRoots.join(", ")}`)

  const ctx: Ctx = { roots: realRoots, base }
  const rule = Object.hasOwn(RULES, prog) ? RULES[prog] : undefined
  if (prog === "git") return ["git", ...checkGit(args, ctx, allowed.git?.subcommands ?? [])]
  // A program added through the override (tests only) gets containment and nothing else:
  // every non-option argument must resolve inside the roots.
  if (!rule) {
    for (const a of args) if (!a.startsWith("-")) checkPath(a, ctx)
    return [prog, ...args]
  }
  return [prog, ...rule(args, ctx)]
}

// ---------------------------------------------------------------------------
// Paths

function contained(p: string, roots: string[]): boolean {
  return roots.some((r) => p === r || p.startsWith(r.endsWith(sep) ? r : r + sep))
}

// Resolves an argument the way the kernel will, one component at a time. Each existing
// component goes through realpath, so a symlink is followed before the next `..` is
// applied: `escape/../secret` lands beside escape's target, not beside escape. Lexical
// normalisation (path.resolve, or Node's JS realpath) would get that wrong. Once a
// component does not exist the kernel cannot walk past it, so the rest is joined
// lexically; the result only has to stay inside a root.
function resolveReal(arg: string, base: string): string {
  if (arg === "") refuse("an empty string is not a valid path argument")
  if (arg.startsWith("~")) refuse(`"${arg}": ~ is not expanded (there is no shell); pass a path inside the venture's folders`)
  let cur = isAbsolute(arg) ? "/" : base
  const segs = arg.split("/")
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i]!
    if (seg === "" || seg === ".") continue
    if (seg === "..") {
      cur = dirname(cur)
      continue
    }
    const next = join(cur, seg)
    try {
      lstatSync(next)
    } catch {
      return resolve(next, ...segs.slice(i + 1))
    }
    try {
      cur = realpathSync.native(next)
    } catch {
      refuse(`"${arg}" goes through a broken symlink`)
    }
  }
  return cur
}

// For exec.ts: does a path git will read (from repo config) resolve inside the roots?
export function resolvesInside(arg: string, base: string, roots: string[]): boolean {
  try {
    const real = roots.flatMap((r) => {
      try {
        return [realpathSync.native(r)]
      } catch {
        return []
      }
    })
    return contained(resolveReal(arg, base), real)
  } catch {
    return false
  }
}

function checkPath(arg: string, ctx: Ctx, base = ctx.base): string {
  const real = resolveReal(arg, base)
  if (!contained(real, ctx.roots)) refuse(`"${arg}" resolves outside the venture's folders (${ctx.roots.join(", ")}); only paths inside them can be read`)
  return real
}

// ---------------------------------------------------------------------------
// Option parsing
//
// Kinds:
//   flag      takes no value
//   value     takes a value that is not a path for this program (exempt from path checks)
//   pattern   like value, and may start with "-" because the program always consumes it
//   num       a number, optionally signed or with a unit letter
//   path      a value that names a file: resolved and contained
//   optional  takes a value only when attached (`--opt=v`, `-Uv`), never the next token
//   lastarg   git's "last argument default": consumes the next token unless it is last
//
// A separate value that starts with "-" is refused (except `pattern`), because if this
// table were wrong about an option's arity the program would read that token as an
// option of its own.
//
// Arity mismatches are the main way a table like this goes wrong: BSD grep's
// `--context` takes its value only when attached, so `--context 9z /outside/file` made
// `9z` the pattern and read the file. Two rules close that class:
// - Outside git, a long option's value must be attached (`--opt=VALUE`). getopt_long
//   and clap both accept that form for required and optional values alike, so the
//   separate token is never consumed on a guess. Short options do consume the next
//   token; each short value option below was checked against the real tool.
// - In git, a separate value is also resolved as a path, so if git did not consume it
//   (an optional value misfiled as required), the token it reads as a positional is
//   still contained.

type Kind = "flag" | "value" | "pattern" | "num" | "path" | "optional" | "lastarg"
type Spec = Record<string, Kind>

const MARKS: Record<string, Kind> = { "=": "value", "=~": "pattern", "=#": "num", "=/": "path", "=?": "optional", "=^": "lastarg" }

// "--oneline -n=# --format= --stat=?" -> { "--oneline": "flag", "-n": "num", ... }
function spec(s: string): Spec {
  const out: Spec = {}
  for (const tok of s.trim().split(/\s+/)) {
    const m = /^(-[^=]+)(=[~#/?^]?)?$/.exec(tok)
    if (!m) throw new Error(`bad spec token ${tok}`)
    out[m[1]!] = m[2] ? MARKS[m[2]]! : "flag"
  }
  return out
}

type Parsed = { opts: { name: string; value?: string }[]; positionals: string[]; afterDashDash: string[] }
type Mode = {
  // GNU, git and ripgrep accept options after positionals; the BSD userland treats them
  // as file names. Tools in the second group refuse such tokens outright, so the two
  // readings can never disagree.
  permute: boolean
  // `-20` as a count (git log, head, tail).
  count?: boolean
  // git: long values may be separate, and a separate value is also path-checked.
  git?: boolean
}

const NUM = /^[+-]?\d+[a-zA-Z]?$/

function parseArgs(prog: string, args: string[], sp: Spec, mode: Mode, ctx: Ctx): Parsed {
  const out: Parsed = { opts: [], positionals: [], afterDashDash: [] }
  const notAllowed = (o: string) => refuse(`${prog}: option "${o}" is not allowed (Orbit allows only read-only options it knows)`)
  const take = (name: string, kind: Kind, value: string | undefined, separate: boolean) => {
    if (value === undefined) refuse(`${prog}: option "${name}" needs a value`)
    if (separate && value.startsWith("-") && kind !== "pattern" && !(kind === "num" && NUM.test(value)))
      refuse(`${prog}: value "${value}" for "${name}" looks like an option; attach it as ${name.startsWith("--") ? `${name}=VALUE` : `${name}VALUE`}`)
    if (kind === "num" && !NUM.test(value)) refuse(`${prog}: option "${name}" takes a number, got "${value}"`)
    if (kind === "path" || (mode.git && separate && kind !== "pattern")) checkPath(value, ctx)
    out.opts.push({ name, value })
  }

  let seenPositional = false
  for (let i = 0; i < args.length; i++) {
    const tok = args[i]!
    if (tok === "--") {
      out.afterDashDash = args.slice(i + 1)
      break
    }
    if (!tok.startsWith("-") || tok === "-") {
      out.positionals.push(tok)
      seenPositional = true
      continue
    }
    if (!mode.permute && seenPositional) refuse(`${prog}: put options before file arguments ("${tok}" came after a file)`)
    if (mode.count && /^-\d+$/.test(tok)) {
      out.opts.push({ name: tok })
      continue
    }
    if (tok.startsWith("--")) {
      const eq = tok.indexOf("=")
      const name = eq === -1 ? tok : tok.slice(0, eq)
      const attached = eq === -1 ? undefined : tok.slice(eq + 1)
      const kind = Object.hasOwn(sp, name) ? sp[name]! : notAllowed(name)
      if (kind === "flag") {
        if (attached !== undefined) refuse(`${prog}: option "${name}" takes no value`)
        out.opts.push({ name })
      } else if (kind === "optional") {
        out.opts.push({ name, value: attached })
      } else if (attached !== undefined) {
        take(name, kind, attached, false)
      } else if (!mode.git) {
        refuse(`${prog}: attach the value to "${name}" as ${name}=VALUE`)
      } else if (kind === "lastarg" && i === args.length - 1) {
        out.opts.push({ name })
      } else {
        take(name, kind, args[++i], true)
      }
      continue
    }
    // Short options, possibly grouped (`-la`) or with an attached value (`-n20`).
    for (let j = 1; j < tok.length; j++) {
      const name = `-${tok[j]}`
      const kind = Object.hasOwn(sp, name) ? sp[name]! : notAllowed(name)
      if (kind === "flag") {
        out.opts.push({ name })
        continue
      }
      const rest = tok.slice(j + 1)
      if (kind === "optional") out.opts.push({ name, value: rest || undefined })
      else if (rest) take(name, kind, rest, false)
      else if (kind === "lastarg" && i === args.length - 1) out.opts.push({ name })
      else take(name, kind, args[++i], true)
      break
    }
  }
  return out
}

const has = (p: Parsed, ...names: string[]) => p.opts.some((o) => names.includes(o.name))

// ---------------------------------------------------------------------------
// git
//
// Threats closed here, with the mitigation for each:
// - Global options that load config or move the repo (-c, --config-env, --exec-path,
//   --git-dir, --work-tree, --paginate/-p, ...): every global option is refused except
//   --no-pager and a -C that stays inside the roots.
// - A repo's own .git/config is project-controlled. Orbit passes
//   `-c core.fsmonitor=false -c core.pager=cat -c log.showSignature=false` itself
//   (verified: log.showSignature=true makes log and show run gpg.program), and `--no-ext-diff --no-textconv`
//   to the subcommands that render diffs (log, show, diff). blame applies textconv
//   filters by default (verified: it runs diff.<driver>.textconv), so it gets
//   `--no-textconv` too. The environment is proxyEnv() below (GIT_CONFIG_NOSYSTEM,
//   GIT_CONFIG_GLOBAL, GIT_PAGER, GIT_TERMINAL_PROMPT, GIT_OPTIONAL_LOCKS), and exec.ts
//   neutralises the repo's filter drivers before running.
// - Aliases: git never lets an alias shadow a builtin, and only builtins are listed.
// - Options that write (--output, -o), execute (--ext-diff, --textconv,
//   --show-signature, --open-files-in-pager, --upload-pack) or read files the agent
//   names outside the parser's sight (blame --contents/-S/--ignore-revs-file, diff
//   --no-index, -O orderfile) are simply absent from the tables.
// - Format placeholders %G? / %GG / %(signature) make git run gpg.program: refused.
// - The repository itself must sit inside the roots, or `git log -p` would show files
//   from a repo that merely contains a root.
//
// Revisions and ranges (main..feat, HEAD~3, a1b2c3d, @{u}, HEAD:src/x) need no special
// exemption: every positional is still resolved as a path, and revision syntax always
// resolves lexically inside the cwd. Something that does reach outside (`../x`, `/etc`)
// is refused whether git would read it as a revision or a path. Everything after `--`
// is a pathspec and is checked the same way.

// Diff rendering: only for subcommands that get --no-ext-diff --no-textconv.
const DIFF = spec(`
  -p -u --patch -s --no-patch --raw --patch-with-raw --patch-with-stat -t --stat=? --compact-summary
  --numstat --shortstat --dirstat=? --cumulative --summary --name-only --name-status
  --color=? --no-color --color-moved=? --no-color-moved --color-moved-ws= --no-color-moved-ws
  --word-diff=? --word-diff-regex=~ --color-words=? --no-renames --rename-empty --no-rename-empty
  --check --full-index --binary --abbrev=? -B=? --break-rewrites=? -M=? --find-renames=? -C=?
  --find-copies=? --find-copies-harder -D --irreversible-delete -l=# --diff-filter= -S=~ -G=~
  --find-object= --pickaxe-all --pickaxe-regex -R --relative=? --no-relative -a --text
  --ignore-cr-at-eol --ignore-space-at-eol -b --ignore-space-change -w --ignore-all-space
  --ignore-blank-lines -I=~ --ignore-matching-lines=~ --inter-hunk-context=# -W --function-context
  --exit-code --quiet --src-prefix= --dst-prefix= --no-prefix --default-prefix
  --line-prefix= --ita-invisible-in-index -U=# --unified=# --minimal --patience --histogram
  --anchored=~ --diff-algorithm= --indent-heuristic --no-indent-heuristic -z --no-ext-diff
  --no-textconv --output-indicator-new= --output-indicator-old= --output-indicator-context=
`)

// Commit walking and formatting, no diff output.
const REV = spec(`
  --oneline --pretty=? --format= --abbrev-commit --no-abbrev-commit --abbrev=? --encoding=
  --expand-tabs=? --no-expand-tabs --notes=? --no-notes --show-notes=? --relative-date --date=
  --parents --children --left-right --graph --show-linear-break=? --decorate=? --no-decorate
  --decorate-refs= --decorate-refs-exclude= --clear-decorations --source --use-mailmap --mailmap
  --no-mailmap --no-use-mailmap --log-size -n=# --max-count=# --skip=# --since= --after= --until=
  --before= --since-as-filter= --author=~ --committer=~ --grep-reflog=~ --grep=~ --all-match
  --invert-grep -i --regexp-ignore-case --basic-regexp -E --extended-regexp -F --fixed-strings -P
  --perl-regexp --remove-empty --merges --no-merges --min-parents=# --max-parents=# --no-min-parents
  --no-max-parents --first-parent --exclude-first-parent-only --not --all --branches=? --tags=?
  --remotes=? --glob= --exclude= --reflog --single-worktree --ignore-missing --cherry-mark
  --cherry-pick --left-only --right-only --cherry -g --walk-reflogs --merge --boundary
  --simplify-by-decoration --full-history --dense --sparse --simplify-merges --ancestry-path=?
  --show-pulls --date-order --author-date-order --topo-order --reverse --no-walk=? --do-walk
  --timestamp --color=? --no-color --follow
`)

// log and show also render merge diffs and line histories.
const LOG = { ...REV, ...DIFF, ...spec("-L=~ --full-diff -m -c --cc --dd --diff-merges= --no-diff-merges --combined-all-paths --root") }

type GitSub = { spec: Spec; count?: boolean; guards?: string[] }

const DIFF_GUARDS = ["--no-ext-diff", "--no-textconv"]

const GIT: Record<string, GitSub> = {
  log: { spec: LOG, count: true, guards: DIFF_GUARDS },
  show: { spec: LOG, guards: DIFF_GUARDS },
  diff: {
    spec: { ...DIFF, ...spec("--cached --staged --merge-base -0 -1 -2 -3 --base --ours --theirs") },
    guards: [...DIFF_GUARDS, "--ignore-submodules=all"],
  },
  status: {
    spec: spec(`-s --short -b --branch --show-stash --porcelain=? --long -u=? --untracked-files=?
      --ignored=? -z --column=? --no-column --ahead-behind --no-ahead-behind --renames
      --no-renames --find-renames=?`),
    guards: ["--ignore-submodules=all"],
  },
  // No -d/-D/-m/-M/-c/-C/-f/-u/--set-upstream-to/--unset-upstream/--edit-description/--track.
  branch: {
    spec: spec(`-a --all -r --remotes -v --verbose -l --list --contains=^ --no-contains=^ --merged=^ --no-merged=^
      --points-at= --sort= --format= --show-current --color=? --no-color --column=? --no-column -i --ignore-case
      --abbrev=? --no-abbrev --omit-empty -q --quiet`),
    guards: ["--no-sort"],
  },
  worktree: { spec: spec("--porcelain -v --verbose -z --expire=") },
  "rev-list": {
    spec: { ...REV, ...spec("--count --objects --objects-edge --header --quiet --no-object-names --in-commit-order") },
    count: true,
  },
  "rev-parse": {
    spec: spec(`--abbrev-ref=? --symbolic --symbolic-full-name --verify -q --quiet --short=? --show-toplevel
      --show-cdup --show-prefix --git-dir --git-common-dir --absolute-git-dir --is-inside-work-tree
      --is-inside-git-dir --is-bare-repository --is-shallow-repository --show-superproject-working-tree
      --show-object-format=? --show-ref-format --all --branches=? --tags=? --remotes=? --glob= --exclude=
      --since= --after= --until= --before= --revs-only --no-revs --flags --no-flags --sq --not --default=`),
  },
  "merge-base": { spec: spec("-a --all --octopus --independent --is-ancestor --fork-point") },
  "for-each-ref": {
    spec: spec(`--count=# --sort= --format= --color=? --shell -s --perl -p --python --tcl --points-at=
      --merged=^ --no-merged=^ --contains=^ --no-contains=^ --ignore-case --omit-empty --exclude=`),
  },
  "ls-files": {
    spec: spec(`-c --cached -d --deleted -m --modified -o --others -i --ignored -s --stage -u --unmerged -k --killed
      -z --directory --no-empty-directory --eol --exclude-standard --error-unmatch --full-name
      --abbrev=? --debug --deduplicate -t -v -f --format= --sparse -x=~ --exclude=~ --with-tree=`),
  },
  blame: {
    spec: spec(`-b --root --show-stats -L=~ -l -t -s -e --show-email -w -M=? -C=? -n --show-number -f --show-name
      -p --porcelain --line-porcelain --incremental -c --reverse= --first-parent --date= --abbrev=? --no-progress
      --color-lines --color-by-age --encoding= --since= --ignore-rev= --minimal --no-textconv`),
    guards: ["--no-textconv"],
  },
  // shortlog's own -n/-s/-c/-e/-w are flags, overriding the revision options of the same name.
  shortlog: { spec: { ...REV, ...spec("-n --numbered -s --summary -e --email -c --committer -w=? --group=") }, count: true },
  describe: {
    spec: spec(`--all --tags --contains --abbrev=? --candidates=# --exact-match --debug --long --match= --exclude=
      --always --first-parent`),
  },
  tag: {
    spec: spec(`-l --list -n=? --contains=^ --no-contains=^ --merged=^ --no-merged=^ --points-at=^ --sort= --format=
      -i --ignore-case --column=? --no-column --color=? --omit-empty`),
    guards: ["--no-sort"],
  },
  // reflog shows log output; diff options are left out because nothing guards its diffs.
  reflog: { spec: REV, count: true },
}

// Each of these neutralises a repo-config key that would otherwise run a program from
// an agent-chosen read (all verified with a marker-file helper):
// - log.showSignature and format.pretty (a default %G? format) make log and show run
//   gpg.program. branch.sort and tag.sort (sorting by signature) do the same for branch
//   and tag, but they are multi-valued: `-c branch.sort=refname` only adds a key and gpg
//   still runs. Those two subcommands get `--no-sort` instead, which drops the config
//   keys and still honours an agent's own (checked) --sort after it;
// - core.hooksPath: commands that refresh the index fire post-index-change.
// - safe.bareRepository=explicit: without it, a committed directory holding HEAD and a
//   commondir is an implicit bare repo whose refs and objects can come from a repo
//   outside the roots. Linked worktrees are unaffected.
// - submodule.recurse=false and diff.ignoreSubmodules=all, plus --ignore-submodules=all
//   on status and diff: status and diff otherwise recurse into submodules, whose own
//   config (.git/modules/<sm>/config) names filter drivers that exec.ts never sees, so
//   their clean filters ran (verified with a marker). diff.ignoreSubmodules alone
//   already stops it; the flag is there because a later --ignore-submodules would win,
//   which is also why that option and --submodule are not in any table.
// - mailmap.file= and mailmap.blob= (verified: the empty value stops the mapping for
//   %aN, shortlog and blame); otherwise the repo config can point the mailmap at any
//   readable file. log.mailmap=false does not stop %aN by itself but turns off the
//   default mapping in log's own output.
// blame.ignoreRevsFile cannot be reset this way: git sorts the list, parses every
// file in it and dies on the first bad line before an empty entry clears anything
// (verified, for -c and for --ignore-revs-file=). exec.ts refuses a repo whose
// ignoreRevsFile resolves outside the roots instead.
// core.worktree cannot be overridden with -c (git reads it from the repo during setup),
// so checkGit passes --work-tree=<repository top> instead; verified to override it.
const REFLOG_WRITES = ["expire", "delete", "drop", "write"]

export const GIT_PREFIX: readonly string[] = [
  "-c", "core.fsmonitor=false", "-c", "core.pager=cat", "-c", "log.showSignature=false",
  "-c", "core.hooksPath=/dev/null", "-c", "format.pretty=medium", "-c", "safe.bareRepository=explicit",
  "-c", "submodule.recurse=false", "-c", "diff.ignoreSubmodules=all",
  "-c", "log.mailmap=false", "-c", "mailmap.file=", "-c", "mailmap.blob=",
]

const BUILTIN_PRETTY = new Set(["oneline", "short", "medium", "full", "fuller", "reference", "raw", "email", "mboxrd"])

// Format and sort values: a user-defined pretty alias (pretty.<name> in repo config) can
// hide %G?, so only builtin names and inline formats are accepted; anything that names a
// signature or %G makes git run gpg.program.
function checkFormat(o: { name: string; value?: string }): void {
  const v = o.value
  if (v === undefined) return
  if (o.name === "--format" || o.name === "--pretty") {
    if (!BUILTIN_PRETTY.has(v) && !/^t?format:/.test(v) && !v.includes("%"))
      refuse(`git: ${o.name}=${v} is not allowed; use a builtin format (${[...BUILTIN_PRETTY].join(", ")}) or an inline one such as --format=%h %s`)
  } else if (o.name !== "--sort") {
    return
  }
  if (/signature/i.test(v) || v.includes("%G")) refuse(`git: ${o.name} values naming signatures or %G make git run gpg, which is not allowed`)
}

function checkGit(args: string[], ctx: Ctx, subcommands: string[]): string[] {
  const globals: string[] = []
  let i = 0
  let base = ctx.base
  for (; i < args.length && args[i]!.startsWith("-"); i++) {
    const tok = args[i]!
    if (tok === "--no-pager") {
      globals.push(tok)
    } else if (tok === "-C") {
      const dir = args[++i]
      if (dir === undefined || dir.startsWith("-")) refuse("git: -C needs a directory inside the venture's folders")
      base = checkPath(dir, ctx, base)
      if (!statSync(base, { throwIfNoEntry: false })?.isDirectory()) refuse(`git: -C "${dir}" is not a directory`)
      globals.push("-C", dir)
    } else {
      refuse(`git: global option "${tok}" is not allowed; Orbit sets git's configuration itself. Put options after the subcommand`)
    }
  }
  const list = subcommands.filter((s) => Object.hasOwn(GIT, s)).join(", ")
  const sub = args[i]
  if (sub === undefined) refuse(`git needs a subcommand: one of ${list}`)
  if (!subcommands.includes(sub) || !Object.hasOwn(GIT, sub)) refuse(`git ${sub} is not allowed. Read-only subcommands: ${list}`)
  let rest = args.slice(i + 1)
  const sc = GIT[sub]!

  // Subcommand words that precede the options, kept in the output argv.
  let head: string[] = []
  if (sub === "worktree") {
    if (rest[0] !== "list") refuse("git worktree is allowed only as `git worktree list`")
    head = ["list"]
    rest = rest.slice(1)
  }
  if (sub === "reflog") {
    if (rest[0] === "show" || rest[0] === "exists") {
      head = [rest[0]]
      rest = rest.slice(1)
    }
    // Refused anywhere, not only first, rather than relying on git's own parser.
    const write = rest.find((a) => REFLOG_WRITES.includes(a))
    if (write) refuse(`git reflog ${write} writes; only \`git reflog [show]\` is allowed`)
  }

  const sub_ctx = { ...ctx, base }
  const p = parseArgs(`git ${sub}`, rest, sc.spec, { permute: true, count: sc.count, git: true }, sub_ctx)

  if (sub === "tag" && !has(p, "-l", "--list")) refuse("git tag is allowed only for listing: add --list (or -l)")
  if (sub === "branch" && p.positionals.length > 0 && !has(p, "-l", "--list"))
    refuse(`git branch with a name creates a branch; to filter, use git branch --list "${p.positionals[0]}"`)
  // `--pretty oneline` is parsed by git as --pretty plus a revision named oneline, and
  // --format needs its value: both must be attached so checkFormat sees the value.
  const end = rest.indexOf("--")
  for (const [k, a] of (end === -1 ? rest : rest.slice(0, end)).entries()) {
    const next = rest[k + 1]
    if (a === "--format" || (a === "--pretty" && next !== undefined && next !== "--" && !next.startsWith("-")))
      refuse(`git: attach the value to ${a} as ${a}=VALUE`)
  }
  for (const o of p.opts) checkFormat(o)
  for (const a of [...p.positionals, ...p.afterDashDash]) checkPath(a, sub_ctx)
  const top = checkRepo(base, ctx.roots)
  checkDiscovery(base, ctx.roots)

  return [...GIT_PREFIX, `--work-tree=${top}`, ...globals, sub, ...(sc.guards ?? []), ...head, ...rest]
}

// git discovers its repository by walking up from the cwd. The first .git it meets on
// that walk is the repository it uses (or a deeper bare repo, which is then inside it),
// so that .git, the gitdir a .git file points at, and any commondir (which a .git
// directory can carry too, redirecting refs and objects to another repo) must be
// inside the roots. Returns the directory holding .git: the working tree top that
// Orbit passes as --work-tree, overriding any core.worktree in the repo's config.
// objects/info/alternates can still point object reads elsewhere; that is left to the
// read rules in sandbox.sb.
function checkRepo(base: string, roots: string[]): string {
  const outside = (what: string) => refuse(`git: the repository's ${what} is outside the venture's folders, so git cannot be run here`)
  for (let dir = base; contained(dir, roots); dir = dirname(dir)) {
    const dotgit = join(dir, ".git")
    const st = lstatSync(dotgit, { throwIfNoEntry: false })
    if (st) {
      if (st.isFile()) {
        const m = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dotgit, "utf8"))
        if (!m) refuse(`git: ${dotgit} is not a gitdir pointer`)
        const gitdir = realOrRefuse(resolve(dir, m[1]!))
        if (!contained(gitdir, roots)) outside("git directory")
        checkCommondir(gitdir, roots, outside)
        return dir
      }
      const real = realOrRefuse(dotgit)
      if (!contained(real, roots)) outside("git directory")
      checkCommondir(real, roots, outside)
      return dir
    }
    if (dirname(dir) === dir) break
  }
  refuse("git: no repository found inside the venture's folders at this cwd")
}

// The whole environment of every program the proxy runs, and of the discovery check
// below, so the two cannot drift: git must see the same configuration when Orbit asks
// where the repository is as when it runs the agent's command. Nothing is inherited
// from Orbit's own environment except HOME and LANG: no GIT_DIR, GIT_WORK_TREE,
// GIT_CONFIG_PARAMETERS, GIT_ALTERNATE_OBJECT_DIRECTORIES, RIPGREP_CONFIG_PATH, and no
// secrets. PATH is fixed rather than inherited, so a relative or project-writable entry
// in Orbit's PATH (pnpm prepends node_modules/.bin) can never pick which binary runs.
export function proxyEnv(): NodeJS.ProcessEnv {
  // Typed as ProcessEnv so spawn accepts it in every consumer, including the web app
  // whose Next types make NODE_ENV mandatory on that interface.
  return {
    PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
    HOME: process.env.HOME ?? homedir(),
    LANG: process.env.LANG || "en_US.UTF-8",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_PAGER: "cat",
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
  } as unknown as NodeJS.ProcessEnv
}

// The static walk above can disagree with git's own discovery (implicit bare repos,
// config Orbit does not parse), so git is asked directly, with Orbit's prefix and a
// config-free environment, where its git dir and common dir are; both must resolve
// inside the roots. A git that cannot find a repository here is a refusal.
function checkDiscovery(base: string, roots: string[]): void {
  let out: string
  try {
    out = execFileSync("git", [...GIT_PREFIX, "rev-parse", "--absolute-git-dir", "--git-common-dir"], {
      cwd: base,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 5000,
      env: proxyEnv(),
    })
  } catch (e) {
    const err = (e as { stderr?: string }).stderr?.trim().split("\n")[0]
    refuse(`git: no usable repository at this cwd${err ? ` (${err})` : ""}`)
  }
  const [gitDir, commonDir] = out.split("\n")
  if (!gitDir || !commonDir) refuse("git: could not determine the repository at this cwd")
  for (const [what, d] of [["git directory", gitDir], ["common git directory", commonDir]] as const) {
    if (!contained(realOrRefuse(resolve(base, d)), roots))
      refuse(`git: the repository's ${what} is outside the venture's folders, so git cannot be run here`)
  }
}

function checkCommondir(gitdir: string, roots: string[], outside: (what: string) => never): void {
  const commondir = join(gitdir, "commondir")
  if (!lstatSync(commondir, { throwIfNoEntry: false })) return
  const common = realOrRefuse(resolve(gitdir, readFileSync(commondir, "utf8").trim()))
  if (!contained(common, roots)) outside("common git directory")
}

function realOrRefuse(p: string): string {
  try {
    return realpathSync.native(p)
  } catch {
    refuse(`could not resolve ${p}`)
  }
}

// ---------------------------------------------------------------------------
// Other programs

type Rule = (args: string[], ctx: Ctx) => string[]

// Plain file tools: options from the table, every positional is a path.
function fileTool(name: string, sp: Spec, mode: Mode): Rule {
  return (args, ctx) => {
    const p = parseArgs(name, args, sp, mode, ctx)
    for (const a of [...p.positionals, ...p.afterDashDash]) checkPath(a, ctx)
    return args
  }
}

// grep and rg: the pattern is the first positional unless -e/-f supplied it. A pattern
// is never a path (`rg /etc/passwd src` searches src for that text), so it is exempt;
// everything else positional is a path.
function searchTool(name: string, sp: Spec, noPattern: string[], orbitFlags: string[]): Rule {
  return (args, ctx) => {
    const p = parseArgs(name, args, sp, { permute: true }, ctx)
    const patternGiven = has(p, "-e", "--regexp", "-f", "--file") || has(p, ...noPattern)
    const all = [...p.positionals, ...p.afterDashDash]
    for (const a of patternGiven ? all : all.slice(1)) checkPath(a, ctx)
    return [...orbitFlags, ...args]
  }
}

// ls: BSD flags minus -L (follows symlinks out of the root when listing).
const LS = spec("-1 -A -a -B -b -C -c -d -F -f -G -g -h -i -k -l -m -n -o -p -q -R -r -S -s -T -t -u -U -v -w -x -@ --color=?")

// file: no -C (compiles a magic file, writes), -m (loads magic from a file), -f (reads
// names from a file, unchecked), -z/-Z (decompresses), -s (reads devices).
const FILE = spec("-b --brief -i -I --mime --mime-type --mime-encoding -h -L -k -N -r -E")

// stat: -f and -t take a format on BSD but are flags on GNU, where the next token would
// be read as a file. Typing them `path` checks the token either way; a format string
// resolves harmlessly inside the cwd.
const STAT = spec("-L -F -n -q -r -s -x -l -f=/ -t=/")

// rg: no --pre/--pre-glob (run a preprocessor), -z/--search-zip (spawn decompressors),
// -L/--follow (follow symlinks out of the root), --hostname-bin (runs a program).
// Orbit adds --no-config so RIPGREP_CONFIG_PATH can never add options.
const RG = spec(`
  -i --ignore-case -S --smart-case -s --case-sensitive -w --word-regexp -x --line-regexp -F --fixed-strings
  -v --invert-match -n --line-number -N --no-line-number -l --files-with-matches --files-without-match
  -c --count --count-matches -o --only-matching --hidden --no-ignore --no-ignore-vcs --no-ignore-parent
  --no-ignore-dot -u --files --type-list --json --no-heading --heading --column --vimgrep --stats
  -U --multiline --multiline-dotall -P --pcre2 --trim -H --with-filename -I --no-filename -0 --null
  -q --quiet --no-messages -p --pretty --passthru -a --text --binary --crlf -b --byte-offset
  --include-zero --no-config
  -e=~ --regexp=~ -g= --glob= --iglob= -t= --type= -T= --type-not= -A=# -B=# -C=# --after-context=#
  --before-context=# --context=# -m=# --max-count=# -d=# --max-depth=# --max-filesize= --sort= --sortr=
  -j=# --threads=# -M=# --max-columns=# -r= --replace= --color= -E= --encoding= -f=/ --file=/ --ignore-file=/
`)

// grep (BSD on macOS): no -R (GNU -R follows every symlink; use -r), -S/-O (follow
// symlinks), -Z/-J/-X/-M (decompressors).
const GREP = spec(`
  -i --ignore-case -y -v --invert-match -w --word-regexp -x --line-regexp -c --count -l --files-with-matches
  -L --files-without-match -n --line-number -h --no-filename -H -o --only-matching -q --quiet --silent
  -s --no-messages -r --recursive -E --extended-regexp -F --fixed-strings -G --basic-regexp -I -a --text
  -b --byte-offset -U --binary --null --line-buffered
  -e=~ --regexp=~ -f=/ --file=/ -A=# -B=# -C=# --after-context=# --before-context=# --context=?
  -m=# --max-count=# --include= --exclude= --exclude-dir= --include-dir= --color=? --colour=?
  --label= --binary-files=
`)

const RULES: Record<string, Rule> = {
  ls: fileTool("ls", LS, { permute: false }),
  cat: fileTool("cat", spec("-b -e -n -s -t -u -v"), { permute: false }),
  head: fileTool("head", spec("-n=# -c=#"), { permute: false, count: true }),
  // tail: no -f/-F (follow forever).
  tail: fileTool("tail", spec("-n=# -c=# -b=# -r -q"), { permute: false, count: true }),
  wc: fileTool("wc", spec("-c -l -m -w -L"), { permute: false }),
  file: fileTool("file", FILE, { permute: false }),
  stat: fileTool("stat", STAT, { permute: false }),
  // du: no -L (follows symlinks out of the root). -I is a name mask, not a path.
  du: fileTool("du", spec("-a -c -h -k -m -g -s -x -A -H -n -d=# -I= -t="), { permute: false }),
  rg: searchTool("rg", RG, ["--files", "--type-list"], ["--no-config"]),
  grep: searchTool("grep", GREP, [], []),
  find: checkFind,
}

// find: [global options] paths... expression. Global options exclude -L/-H/-f (follow
// symlinks, or name start points outside the path list). Predicates are an allowlist;
// their values (`-name '*.md'`, `-mtime -2`, `-type f`) are patterns and numbers that
// find always consumes, so they are exempt, except the ones that name a reference file.
const FIND_GLOBAL = new Set(["-P", "-E", "-s", "-x", "-d"])
const FIND_NULLARY = new Set([
  "-print", "-print0", "-ls", "-prune", "-empty", "-true", "-false", "-depth", "-d", "-xdev", "-mount",
  "-nouser", "-nogroup", "-quit", "-not", "-and", "-a", "-or", "-o", "-readable", "-writable", "-executable",
  "(", ")", "!", ",",
])
const FIND_VALUE = new Set([
  "-name", "-iname", "-path", "-ipath", "-wholename", "-iwholename", "-regex", "-iregex", "-lname", "-ilname",
  "-type", "-mtime", "-mmin", "-atime", "-amin", "-ctime", "-cmin", "-size", "-perm", "-user", "-group", "-uid",
  "-gid", "-links", "-maxdepth", "-mindepth", "-inum", "-fstype", "-newermt", "-newerct", "-newerat",
  "-newerBt", "-flags",
])
const FIND_PATH = new Set(["-newer", "-anewer", "-cnewer", "-samefile"])

function checkFind(args: string[], ctx: Ctx): string[] {
  const notAllowed = (t: string) =>
    refuse(`find: "${t}" is not allowed (no -exec/-ok/-delete/-fprint/-fls, no symlink following); use -print or -ls`)
  let i = 0
  for (; i < args.length && FIND_GLOBAL.has(args[i]!); i++);
  if (i < args.length && ["-L", "-H", "-f"].includes(args[i]!)) notAllowed(args[i]!)
  for (; i < args.length; i++) {
    const t = args[i]!
    if (t.startsWith("-") || t === "(" || t === "!" || t === ")" || t === ",") break
    checkPath(t, ctx)
  }
  for (; i < args.length; i++) {
    const t = args[i]!
    if (FIND_NULLARY.has(t)) continue
    if (FIND_VALUE.has(t) || FIND_PATH.has(t)) {
      const v = args[++i]
      if (v === undefined) refuse(`find: "${t}" needs a value`)
      if (FIND_PATH.has(t)) checkPath(v, ctx)
      continue
    }
    if (t.startsWith("-")) notAllowed(t)
    refuse(`find: "${t}" is not a predicate; start paths must come before the expression`)
  }
  return args
}
