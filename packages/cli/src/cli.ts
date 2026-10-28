#!/usr/bin/env -S node --import tsx
import { execFileSync } from "node:child_process"
import { Command } from "commander"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { createToolsServer, rootsFor, runBriefing, runDig } from "@orbit/agent"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { addFolder, editVentures, folderSlug, loadVentures, resolveFolder, venturesPath } from "@orbit/attribute"
import { latestBrief, open, openReadonly, utcDate, type DigRow } from "@orbit/db"
import { connectGa, readSecret, repoFolders } from "@orbit/collectors"
import { loadConfig, runAll, runStage, STAGES, startDaemon, type Stage } from "@orbit/daemon"
import { doctor } from "./doctor.ts"
import { init } from "./init.ts"
import { cliVersion } from "./version.ts"

const program = new Command("orbit").description("Local-first founder cockpit").version(cliVersion())

program
  .command("init")
  .description("create ~/.orbit, apply the DDL, scaffold config.json and ventures.yml")
  .option("--root <path>", "where the product folders live", undefined)
  .option("--vault <path>", "Obsidian vault for the projection")
  .action((opts: { root?: string; vault?: string }) => {
    for (const line of init(opts)) console.log(line)
    console.log("next: `orbit add <folder>` for each project (or edit ~/.orbit/ventures.yml), then `orbit run all`")
  })

program
  .command("add")
  .description("add a project folder from anywhere: a venture of its own, or another folder of --venture")
  .argument("<folder>", "the project's folder")
  .option("--venture <id>", "add the folder to this existing venture instead")
  .option("--name <name>", "name for the new venture (default: from the folder name)")
  .action((input: string, opts: { venture?: string; name?: string }) => {
    if (!existsSync(venturesPath())) return program.error("no ventures.yml yet; run `orbit init` first")
    if (opts.venture && opts.name) console.error(`warning: --name is ignored when adding to an existing venture (${opts.venture})`)
    let folder: string
    try {
      folder = resolveFolder(input)
      editVentures((text) => addFolder(text, folder, opts))
    } catch (e) {
      return program.error((e as Error).message)
    }
    if (!existsSync(join(folder, ".git"))) console.error(`warning: ${folder} is not a git repo, so Orbit has no history to read there`)
    console.log(opts.venture ? `added ${folder} to ${opts.venture}` : `added ${folder} as venture ${folderSlug(folder)}`)
  })

program
  .command("doctor")
  .description("check runtime, native module, config, secrets and database")
  .action(async () => {
    const checks = await doctor()
    for (const c of checks) console.log(`${c.ok ? "ok  " : "FAIL"}  ${c.name.padEnd(22)} ${c.detail}`)
    if (checks.some((c) => !c.ok)) process.exitCode = 1
  })

program
  .command("run")
  .description(`run a pipeline stage now, in the foreground (${STAGES.join("|")}|all)`)
  .argument("<stage>")
  .option("--date <date>", "YYYY-MM-DD", utcDate())
  .action(async (stage: string, opts: { date: string }) => {
    if (stage !== "all" && !(STAGES as readonly string[]).includes(stage)) {
      program.error(`unknown stage "${stage}"`)
    }
    const db = open()
    const log = (msg: string, extra?: Record<string, unknown>) =>
      console.log(msg, extra && Object.keys(extra).length ? JSON.stringify(extra) : "")
    const results = stage === "all" ? await runAll({ db, date: opts.date, log }) : [await runStage(stage as Stage, { db, date: opts.date, log })]
    db.close()
    if (results.some((r) => r.status === "failed")) process.exitCode = 1
  })

program
  .command("start")
  .description("start the daemon (only --foreground is built so far)")
  .option("--foreground", "run in this terminal")
  .action((opts: { foreground?: boolean }) => {
    if (!opts.foreground) {
      program.error("the launchd installer is not built yet; use `orbit start --foreground`")
    }
    startDaemon({ foreground: true })
  })

program
  .command("daemon")
  .description("run the daemon process (what launchd invokes)")
  .action(() => startDaemon({ foreground: false }))

program
  .command("open")
  .description("open the cockpit in the browser")
  .action(() => {
    execFileSync("open", [`http://127.0.0.1:${loadConfig().port}`])
  })

const connect = program.command("connect").description("sign in to an external source")

connect
  .command("ga")
  .description("connect Google Analytics (read-only) with a Desktop app OAuth client")
  .action(async () => {
    const clientId = readSecret("ORBIT_GA_CLIENT_ID")
    const clientSecret = readSecret("ORBIT_GA_CLIENT_SECRET")
    if (!clientId || !clientSecret) {
      console.log(
        [
          "Missing ORBIT_GA_CLIENT_ID or ORBIT_GA_CLIENT_SECRET in ~/.orbit/secrets.env.",
          "Create them once:",
          "  1. In Google Cloud Console, enable the Google Analytics Data API for a project.",
          "  2. APIs & Services > Credentials > Create credentials > OAuth client ID, type \"Desktop app\".",
          "  3. Add to ~/.orbit/secrets.env (chmod 600):",
          "       ORBIT_GA_CLIENT_ID=<client id>",
          "       ORBIT_GA_CLIENT_SECRET=<client secret>",
          "  4. Run `orbit connect ga` again.",
        ].join("\n"),
      )
      process.exitCode = 1
      return
    }
    const token = await connectGa({
      clientId,
      clientSecret,
      open: (url) => {
        console.log(`Opening your browser. If nothing opens, visit:\n${url}`)
        execFileSync("open", [url])
      },
    })
    console.log(`connected Google Analytics (account ${token.account})`)
  })

program
  .command("brief")
  .description("run the venture briefing agent now and print the validation report")
  .argument("<venture>", "venture id from ventures.yml")
  .action(async (ventureId: string) => {
    if (!loadVentures().some((v) => v.id === ventureId)) return program.error(`unknown venture "${ventureId}"`)
    const r = await runBriefing(ventureId, "manual")
    const db = openReadonly()
    const run = db.prepare("SELECT model, turns, cost_usd FROM agent_run WHERE id = ?").get(r.runId) as
      | { model: string | null; turns: number | null; cost_usd: number | null }
      | undefined
    const tools = db.prepare("SELECT tool, COUNT(*) n FROM observation WHERE run_id = ? GROUP BY tool ORDER BY tool").all(r.runId) as Array<{ tool: string; n: number }>
    const brief = r.status === "ok" ? latestBrief(db, ventureId) : null
    db.close()
    console.log(`status   ${r.status}${r.error ? `: ${r.error}` : ""}`)
    console.log(`run      ${r.runId}  model ${run?.model ?? "-"}  turns ${run?.turns ?? "-"}  cost $${run?.cost_usd?.toFixed(2) ?? "-"}`)
    console.log(`reads    ${tools.map((t) => `${t.tool} ${t.n}`).join(", ") || "none"}`)
    if (brief) {
      const report = JSON.parse(brief.report) as { checked: number; dropped: number; downgraded: number; ids_rejected: string[]; reasons: string[] }
      console.log(`report   checked ${report.checked}, dropped ${report.dropped}, downgraded ${report.downgraded}, ids rejected ${report.ids_rejected.length}`)
      for (const reason of report.reasons) console.log(`         ${reason}`)
    }
    if (r.status !== "ok") process.exitCode = 1
  })

program
  .command("dig")
  .description("dig into one issue now and print the validated result")
  .argument("<issue>", "issue id")
  .action(async (issueId: string) => {
    const r = await runDig(issueId)
    const db = openReadonly()
    const run = r.runId
      ? (db.prepare("SELECT model, turns, cost_usd FROM agent_run WHERE id = ?").get(r.runId) as
          | { model: string | null; turns: number | null; cost_usd: number | null }
          | undefined)
      : undefined
    const dig = r.digId ? (db.prepare("SELECT * FROM dig WHERE id = ?").get(r.digId) as DigRow | undefined) : undefined
    db.close()
    console.log(`status   ${r.status}${r.error ? `: ${r.error}` : ""}`)
    console.log(`run      ${r.runId ?? "-"}  model ${run?.model ?? "-"}  turns ${run?.turns ?? "-"}  cost $${run?.cost_usd?.toFixed(2) ?? "-"}`)
    if (dig) {
      const report = JSON.parse(dig.report) as { checked: number; dropped: number; downgraded: number; ids_rejected: string[]; reasons: string[] }
      console.log(`dig      ${dig.id}`)
      console.log(`report   checked ${report.checked}, dropped ${report.dropped}, downgraded ${report.downgraded}, ids rejected ${report.ids_rejected.length}`)
      for (const reason of report.reasons) console.log(`         ${reason}`)
      console.log(JSON.stringify(JSON.parse(dig.valid_json), null, 2))
    }
    if (r.status !== "ok") process.exitCode = 1
  })

// Spawned by the agent runner as the headless run's only MCP server. stdout carries the
// MCP protocol and nothing else, so every message here goes to stderr.
program
  .command("agent-tools", { hidden: true })
  .description("serve the agent's contained tools over stdio for one run")
  .requiredOption("--run <id>", "agent_run id the observations belong to")
  .requiredOption("--venture <id>", "venture whose folders the run may read")
  .option("--folder <path>", "narrow the run to this one of the venture's repo folders")
  .action(async (opts: { run: string; venture: string; folder?: string }) => {
    const venture = loadVentures().find((v) => v.id === opts.venture)
    if (!venture) return program.error(`unknown venture "${opts.venture}"`)
    const db = open()
    const run = db.prepare("SELECT venture_id FROM agent_run WHERE id = ?").get(opts.run) as { venture_id: string } | undefined
    if (!run || run.venture_id !== venture.id) {
      db.close()
      return program.error(`unknown run "${opts.run}" for venture "${venture.id}"`)
    }
    if (opts.folder !== undefined && !repoFolders(venture.folders).includes(opts.folder)) {
      db.close()
      return program.error(`folder "${opts.folder}" is not one of venture "${venture.id}"'s repo folders`)
    }
    const roots = rootsFor(opts.folder !== undefined ? { ...venture, folders: [opts.folder] } : venture)
    if (roots.length === 0) {
      db.close()
      return program.error(`venture "${venture.id}" has no repo folders to read`)
    }
    const server = createToolsServer({ db, runId: opts.run, roots })
    const transport = new StdioServerTransport()
    transport.onclose = () => db.close()
    await server.connect(transport)
  })

program.parseAsync()
