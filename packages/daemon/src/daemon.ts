import { spawn, type ChildProcess } from "node:child_process"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { Cron } from "croner"
import { assetPath, open, packageRoot } from "@orbit/db"
import { loadConfig } from "./config.ts"
import { makeLogger } from "./log.ts"
import { runAll, runStage } from "./pipeline.ts"

const MISSED_AFTER_MS = 20 * 3_600_000

/**
 * `orbit serve`: the Next.js server plus the croner scheduler, in one
 * process (D3). Nothing thinks between runs (D4). The background service
 * (service.ts) runs this; `orbit start --foreground` runs it in the terminal.
 */
export function startDaemon({ foreground }: { foreground: boolean }): void {
  const config = loadConfig()
  const log = makeLogger(foreground)
  const db = open()
  const plog = (msg: string, extra?: Record<string, unknown>) => log.info(extra ?? {}, msg)

  const web = startWeb(config.port)
  // The web server is the point of the process: if it dies, exit so launchd or
  // systemd starts the whole daemon again instead of leaving a scheduler alone.
  web.on("exit", (code, signal) => {
    log.error({ code, signal }, "web server exited")
    process.exit(1)
  })
  log.info({ port: config.port }, `orbit listening on http://127.0.0.1:${config.port}`)

  const failed = (what: string) => (e: unknown) => log.error({ err: (e as Error).message }, `${what} failed`)
  const nightly = new Cron(config.schedule.nightly, () => {
    runAll({ db, log: plog }).catch(failed("nightly"))
  })
  if (config.schedule.light) {
    // Caught like the other jobs: croner does not await the callback, so a throw here
    // would be an unhandled rejection that takes the daemon down.
    new Cron(config.schedule.light, () => {
      runStage("collect", { db, log: plog })
        .then(() => runStage("attribute", { db, log: plog }))
        .catch(failed("light"))
    })
  }

  // A 05:00 job does not fire while the Mac sleeps. Every five minutes, run
  // the missed day once if the last nightly is more than 20h old (docs/06).
  const catchUp = () => {
    const last = db
      .prepare("SELECT MAX(started_at) FROM run WHERE stage = 'render'")
      .pluck()
      .get() as string | null
    if (!last || Date.now() - new Date(last).getTime() > MISSED_AFTER_MS) {
      log.info({ last }, "nightly missed, catching up")
      runAll({ db, log: plog }).catch(failed("catch-up"))
    }
  }
  setInterval(catchUp, 5 * 60_000)
  log.info({ next: nightly.nextRun()?.toISOString() }, "nightly scheduled")

  const stop = () => {
    nightly.stop()
    web.kill("SIGTERM")
    db.close()
    process.exit(0)
  }
  process.on("SIGINT", stop)
  process.on("SIGTERM", stop)
}

/**
 * Bound to 127.0.0.1 only. Installed: the shipped standalone server, told where
 * the package is (ORBIT_PKG) so its bundled code never has to guess. In a
 * checkout: the standalone server when its static assets sit beside it (the
 * publish step copies them, docs/06), `next start` over a plain build, `next dev`
 * otherwise.
 */
function startWeb(port: number): ChildProcess {
  const { root, kind } = packageRoot()
  const web = assetPath("web")
  const env = { ...process.env, PORT: String(port), HOSTNAME: "127.0.0.1" }
  // Inherited: in the foreground that is the terminal, under the service its log files.
  const stdio = "inherit"
  if (kind === "installed") {
    return spawn(process.execPath, [join(web, "server.js")], { env: { ...env, ORBIT_PKG: root }, stdio })
  }
  const standalone = join(web, ".next", "standalone", "apps", "web")
  if (existsSync(join(standalone, ".next", "static"))) {
    return spawn(process.execPath, [join(standalone, "server.js")], { env, stdio })
  }
  const mode = existsSync(join(web, ".next", "BUILD_ID")) ? "start" : "dev"
  return spawn("pnpm", ["exec", "next", mode, "-H", "127.0.0.1", "-p", String(port)], { cwd: web, env, stdio })
}
