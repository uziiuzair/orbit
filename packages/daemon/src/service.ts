import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { request } from "node:http"
import { join } from "node:path"
import { orbitHome, packageRoot } from "@orbit/db"
import { loadConfig } from "./config.ts"

/**
 * The background service (docs/06, D3): a launchd LaunchAgent on macOS, a systemd
 * user unit on Linux. Either one runs `orbit serve` with KeepAlive, so Orbit
 * survives terminal close and reboot. `orbit stop` removes the file as well as
 * stopping the job; a plist left in LaunchAgents would start Orbit again at login.
 */

export const LABEL = "fyi.ooozzy.orbit"
const UNIT = "orbit.service"

export type ServiceKind = "launchd" | "systemd"

/** How the service starts Orbit: absolute paths, resolved when it is installed. */
export interface ServiceSpec {
  /** argv: node, its flags, the CLI script, `serve`. */
  args: string[]
  /** Folder the job runs in: the package root, which a checkout's `--import tsx` resolves from. */
  cwd: string
  /** The installing shell's PATH, so git, claude and conduit resolve under launchd/systemd too. */
  path: string
  /** Set only when the installer had ORBIT_HOME set. */
  orbitHome?: string
  outLog: string
  errLog: string
}

/** Runs one command; throws on a non-zero exit. Injected so tests never touch launchctl. */
export type Run = (cmd: string, args: string[]) => string

const realRun: Run = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })

export function serviceKind(platform: NodeJS.Platform = process.platform): ServiceKind | null {
  return platform === "darwin" ? "launchd" : platform === "linux" ? "systemd" : null
}

/** The spec for this process: the same node and CLI that ran `orbit start`. */
export function currentSpec(env: NodeJS.ProcessEnv = process.env): ServiceSpec {
  const script = realpathSync(process.argv[1]!)
  const out = join(orbitHome(), "out")
  return {
    args: [realpathSync(process.execPath), ...process.execArgv, script, "serve"],
    cwd: packageRoot().root,
    path: env.PATH ?? "/usr/bin:/bin",
    orbitHome: env.ORBIT_HOME,
    outLog: join(out, "service.out.log"),
    errLog: join(out, "service.err.log"),
  }
}

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

export function launchdPlist(spec: ServiceSpec): string {
  const str = (s: string) => `<string>${xml(s)}</string>`
  const env = [`    <key>PATH</key>${str(spec.path)}`]
  if (spec.orbitHome) env.push(`    <key>ORBIT_HOME</key>${str(spec.orbitHome)}`)
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${str(LABEL)}
  <key>ProgramArguments</key>
  <array>
${spec.args.map((a) => `    ${str(a)}`).join("\n")}
  </array>
  <key>WorkingDirectory</key>${str(spec.cwd)}
  <key>EnvironmentVariables</key>
  <dict>
${env.join("\n")}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key>${str(spec.outLog)}
  <key>StandardErrorPath</key>${str(spec.errLog)}
</dict>
</plist>
`
}

/** systemd unit values: quote every argument, escape `\`, `"`, `%` and `$`. */
const unitArg = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%").replace(/\$/g, "$$$$")}"`

export function systemdUnit(spec: ServiceSpec): string {
  const env = [`Environment=${unitArg(`PATH=${spec.path}`)}`]
  if (spec.orbitHome) env.push(`Environment=${unitArg(`ORBIT_HOME=${spec.orbitHome}`)}`)
  return `[Unit]
Description=Orbit, the local-first founder cockpit

[Service]
ExecStart=${spec.args.map(unitArg).join(" ")}
WorkingDirectory=${unitArg(spec.cwd)}
${env.join("\n")}
Restart=always
RestartSec=5
StandardOutput=append:${spec.outLog}
StandardError=append:${spec.errLog}

[Install]
WantedBy=default.target
`
}

export function serviceFile(kind: ServiceKind, home: string = process.env.HOME ?? ""): string {
  return kind === "launchd"
    ? join(home, "Library", "LaunchAgents", `${LABEL}.plist`)
    : join(home, ".config", "systemd", "user", UNIT)
}

const sleepMs = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

const uid = () => String(process.getuid?.() ?? "")
const target = () => `gui/${uid()}/${LABEL}`

export type ServiceState =
  | { state: "running"; pid: number | null }
  | { state: "stopped" } // installed, not running
  | { state: "absent" }

export function serviceState(kind: ServiceKind, run: Run = realRun, home?: string): ServiceState {
  if (kind === "launchd") {
    let out: string
    try {
      out = run("launchctl", ["print", target()])
    } catch {
      return existsSync(serviceFile(kind, home)) ? { state: "stopped" } : { state: "absent" }
    }
    const pid = /^\s*pid = (\d+)/m.exec(out)
    return /^\s*state = running/m.test(out) ? { state: "running", pid: pid ? Number(pid[1]) : null } : { state: "stopped" }
  }
  if (!existsSync(serviceFile(kind, home))) return { state: "absent" }
  let active = ""
  try {
    active = run("systemctl", ["--user", "is-active", UNIT]).trim()
  } catch {
    // is-active exits non-zero for anything but active
  }
  if (active !== "active") return { state: "stopped" }
  let pid: number | null = null
  try {
    const n = Number(run("systemctl", ["--user", "show", "-p", "MainPID", "--value", UNIT]).trim())
    pid = n > 0 ? n : null
  } catch {
    // pid is a nicety
  }
  return { state: "running", pid }
}

/** Writes the service file and (re)loads it, so a second `orbit start` picks up a new node path. */
export function installService(kind: ServiceKind, spec: ServiceSpec, run: Run = realRun, home?: string): void {
  const file = serviceFile(kind, home)
  mkdirSync(join(file, ".."), { recursive: true })
  mkdirSync(join(spec.outLog, ".."), { recursive: true })
  if (kind === "launchd") {
    try {
      run("launchctl", ["bootout", target()])
      // bootout returns before the job is gone; bootstrapping too early fails with
      // "Input/output error".
      for (let i = 0; i < 50; i++) {
        run("launchctl", ["print", target()])
        sleepMs(100)
      }
    } catch {
      // not loaded, or gone
    }
    writeFileSync(file, launchdPlist(spec))
    run("launchctl", ["bootstrap", `gui/${uid()}`, file])
  } else {
    writeFileSync(file, systemdUnit(spec))
    run("systemctl", ["--user", "daemon-reload"])
    run("systemctl", ["--user", "enable", UNIT])
    run("systemctl", ["--user", "restart", UNIT])
  }
}

/** Stops the job and deletes its file. Returns false when nothing was installed. */
export function removeService(kind: ServiceKind, run: Run = realRun, home?: string): boolean {
  const file = serviceFile(kind, home)
  const had = existsSync(file)
  if (kind === "launchd") {
    let loaded = true
    try {
      run("launchctl", ["bootout", target()])
    } catch {
      loaded = false
    }
    rmSync(file, { force: true })
    return had || loaded
  }
  if (had) {
    try {
      run("systemctl", ["--user", "disable", "--now", UNIT])
    } catch {
      // already stopped
    }
    rmSync(file, { force: true })
    run("systemctl", ["--user", "daemon-reload"])
  }
  return had
}

/**
 * True when something answers HTTP on Orbit's port.
 *
 * Probes with `node:http`, not `fetch`. Node 24's bundled undici calls
 * `socket.setTypeOfService` before the first write, and when the connection is reset
 * between connect and that write (a server mid-restart, exactly what `orbit restart`
 * polls against) macOS answers EINVAL, which undici throws as an uncaught exception
 * rather than rejecting the promise (nodejs/undici#6075). `http.request` never sets
 * the socket option, so every failure here arrives on the `error` event.
 */
export function webAnswers(port: number = loadConfig().port, timeoutMs = 1_500): Promise<boolean> {
  return new Promise((resolve) => {
    const req = request(
      { host: "127.0.0.1", port, path: "/", method: "HEAD", timeout: timeoutMs },
      (res) => {
        res.resume()
        resolve(true)
      }
    )
    req.on("timeout", () => req.destroy())
    req.on("error", () => resolve(false))
    req.end()
  })
}

/** Polls until the web server answers or `ms` runs out. */
export async function waitForWeb(port: number, ms: number): Promise<boolean> {
  const until = Date.now() + ms
  while (Date.now() < until) {
    if (await webAnswers(port)) return true
    await new Promise((r) => setTimeout(r, 500))
  }
  return false
}

/** The last lines of a log, for a start that never came up. */
export function tailFile(file: string, lines = 15): string {
  try {
    return readFileSync(file, "utf8").trimEnd().split("\n").slice(-lines).join("\n")
  } catch {
    return ""
  }
}
