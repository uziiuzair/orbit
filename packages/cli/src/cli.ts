#!/usr/bin/env -S node --import tsx
import { execFileSync } from "node:child_process"
import { Command } from "commander"
import { open, utcDate } from "@orbit/db"
import { loadConfig, runAll, runStage, STAGES, startDaemon, type Stage } from "@orbit/daemon"
import { doctor } from "./doctor.ts"
import { init } from "./init.ts"

const program = new Command("orbit").description("Local-first founder cockpit").version("0.0.1")

program
  .command("init")
  .description("create ~/.orbit, apply the DDL, scaffold config.json and ventures.yml")
  .option("--root <path>", "where the product folders live", undefined)
  .option("--vault <path>", "Obsidian vault for the projection")
  .action((opts: { root?: string; vault?: string }) => {
    for (const line of init(opts)) console.log(line)
    console.log("next: edit ~/.orbit/ventures.yml, then `orbit run all`")
  })

program
  .command("doctor")
  .description("check runtime, native module, config, secrets and database")
  .action(() => {
    const checks = doctor()
    for (const c of checks) console.log(`${c.ok ? "ok  " : "FAIL"}  ${c.name.padEnd(22)} ${c.detail}`)
    if (checks.some((c) => !c.ok)) process.exitCode = 1
  })

program
  .command("run")
  .description(`run a pipeline stage now, in the foreground (${STAGES.join("|")}|all)`)
  .argument("<stage>")
  .option("--date <date>", "YYYY-MM-DD", utcDate())
  .action((stage: string, opts: { date: string }) => {
    if (stage !== "all" && !(STAGES as readonly string[]).includes(stage)) {
      program.error(`unknown stage "${stage}"`)
    }
    const db = open()
    const log = (msg: string, extra?: Record<string, unknown>) =>
      console.log(msg, extra && Object.keys(extra).length ? JSON.stringify(extra) : "")
    const results = stage === "all" ? runAll({ db, date: opts.date, log }) : [runStage(stage as Stage, { db, date: opts.date, log })]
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

program.parse()
