import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createServer, type Server } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
  installService,
  LABEL,
  launchdPlist,
  removeService,
  serviceFile,
  serviceKind,
  serviceState,
  systemdUnit,
  waitForWeb,
  webAnswers,
  type Run,
  type ServiceSpec,
} from "./service.ts"

const spec: ServiceSpec = {
  args: ["/opt/node/bin/node", "/lib/node_modules/@ooozzy/orbit/dist/cli.js", "serve"],
  cwd: "/lib/node_modules/@ooozzy/orbit",
  path: "/Users/me/.local/bin:/usr/bin:/bin",
  outLog: "/Users/me/.orbit/out/service.out.log",
  errLog: "/Users/me/.orbit/out/service.err.log",
}

/** A fake launchctl/systemctl: records calls, answers from `replies`, throws for `fails`. */
function fake(replies: Record<string, string> = {}, fails: string[] = []) {
  const calls: string[] = []
  const run: Run = (cmd, args) => {
    const line = [cmd, ...args].join(" ")
    calls.push(line)
    const key = Object.keys(replies).find((k) => line.startsWith(k))
    if (fails.some((f) => line.startsWith(f))) throw new Error(`${line} failed`)
    return key ? replies[key]! : ""
  }
  return { run, calls }
}

let home: string
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "orbit-svc-")))
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

describe("service files", () => {
  it("picks launchd on macOS, systemd on Linux, nothing elsewhere", () => {
    expect(serviceKind("darwin")).toBe("launchd")
    expect(serviceKind("linux")).toBe("systemd")
    expect(serviceKind("win32")).toBeNull()
  })

  it("lives in LaunchAgents and the systemd user folder", () => {
    expect(serviceFile("launchd", "/h")).toBe(`/h/Library/LaunchAgents/${LABEL}.plist`)
    expect(serviceFile("systemd", "/h")).toBe("/h/.config/systemd/user/orbit.service")
  })

  it("the plist runs `serve` with absolute paths, the installer's PATH and KeepAlive", () => {
    const p = launchdPlist(spec)
    expect(p).toContain(`<key>Label</key><string>${LABEL}</string>`)
    expect(p).toContain(
      "<string>/opt/node/bin/node</string>\n    <string>/lib/node_modules/@ooozzy/orbit/dist/cli.js</string>\n    <string>serve</string>",
    )
    expect(p).toContain("<key>PATH</key><string>/Users/me/.local/bin:/usr/bin:/bin</string>")
    expect(p).toContain("<key>WorkingDirectory</key><string>/lib/node_modules/@ooozzy/orbit</string>")
    expect(p).toContain("<key>RunAtLoad</key><true/>")
    expect(p).toContain("<key>KeepAlive</key><true/>")
    expect(p).toContain("<key>StandardErrorPath</key><string>/Users/me/.orbit/out/service.err.log</string>")
    expect(p).not.toContain("ORBIT_HOME")
  })

  it("the plist escapes XML and carries ORBIT_HOME only when set", () => {
    const p = launchdPlist({ ...spec, cwd: "/a & <b>", orbitHome: "/tmp/o\"h" })
    expect(p).toContain("<string>/a &amp; &lt;b&gt;</string>")
    expect(p).toContain("<key>ORBIT_HOME</key><string>/tmp/o&quot;h</string>")
  })

  it("the systemd unit quotes arguments and escapes %, $, quotes and backslashes", () => {
    const u = systemdUnit({ ...spec, args: ["/my node/node", "/x/100%/cli.js", "serve"], path: "/a$b:/c\\d\"e" })
    expect(u).toContain('ExecStart="/my node/node" "/x/100%%/cli.js" "serve"')
    expect(u).toContain('Environment="PATH=/a$$b:/c\\\\d\\"e"')
    expect(u).toContain("Restart=always")
    expect(u).toContain("WantedBy=default.target")
    expect(u).toContain("StandardError=append:/Users/me/.orbit/out/service.err.log")
  })
})

describe("launchd", () => {
  const running = `gui/501/${LABEL} = {\n\tstate = running\n\tpid = 4242\n}`

  it("reads running and the pid from launchctl print", () => {
    const { run } = fake({ "launchctl print": running })
    expect(serviceState("launchd", run, home)).toEqual({ state: "running", pid: 4242 })
  })

  it("loaded but not running is stopped; not loaded is stopped with a plist, absent without", () => {
    expect(serviceState("launchd", fake({ "launchctl print": "\tstate = not running\n" }).run, home)).toEqual({ state: "stopped" })
    const notLoaded = fake({}, ["launchctl print"]).run
    expect(serviceState("launchd", notLoaded, home)).toEqual({ state: "absent" })
    mkdirSync(join(home, "Library", "LaunchAgents"), { recursive: true })
    writeFileSync(serviceFile("launchd", home), "x")
    expect(serviceState("launchd", notLoaded, home)).toEqual({ state: "stopped" })
  })

  it("install unloads any old job, writes the plist and bootstraps it", () => {
    const { run, calls } = fake({}, ["launchctl bootout", "launchctl print"])
    const logs = { outLog: join(home, "out", "o.log"), errLog: join(home, "out", "e.log") }
    installService("launchd", { ...spec, ...logs }, run, home)
    expect(calls[0]).toMatch(/^launchctl bootout gui\/\d+\/fyi\.ooozzy\.orbit$/)
    expect(calls.at(-1)).toBe(`launchctl bootstrap gui/${process.getuid!()} ${serviceFile("launchd", home)}`)
    expect(readFileSync(serviceFile("launchd", home), "utf8")).toBe(launchdPlist({ ...spec, ...logs }))
    expect(existsSync(join(home, "out"))).toBe(true)
  })

  it("install waits for a loaded job to go before bootstrapping", () => {
    let prints = 0
    const calls: string[] = []
    const run: Run = (cmd, args) => {
      calls.push(`${cmd} ${args[0]}`)
      if (args[0] === "print" && ++prints > 2) throw new Error("gone")
      return ""
    }
    installService("launchd", { ...spec, outLog: join(home, "o"), errLog: join(home, "e") }, run, home)
    expect(calls).toEqual(["launchctl bootout", "launchctl print", "launchctl print", "launchctl print", "launchctl bootstrap"])
  })

  it("remove boots the job out and deletes the plist, so login does not start it again", () => {
    mkdirSync(join(home, "Library", "LaunchAgents"), { recursive: true })
    writeFileSync(serviceFile("launchd", home), "x")
    const { run, calls } = fake()
    expect(removeService("launchd", run, home)).toBe(true)
    expect(calls).toEqual([`launchctl bootout gui/${process.getuid!()}/${LABEL}`])
    expect(existsSync(serviceFile("launchd", home))).toBe(false)
  })

  it("remove with nothing installed or loaded says so", () => {
    expect(removeService("launchd", fake({}, ["launchctl bootout"]).run, home)).toBe(false)
  })
})

describe("systemd", () => {
  it("absent without a unit file, and never asks systemctl", () => {
    const { run, calls } = fake()
    expect(serviceState("systemd", run, home)).toEqual({ state: "absent" })
    expect(calls).toEqual([])
  })

  it("running with the main pid when active; stopped otherwise", () => {
    mkdirSync(join(home, ".config", "systemd", "user"), { recursive: true })
    writeFileSync(serviceFile("systemd", home), "x")
    const active = fake({ "systemctl --user is-active": "active\n", "systemctl --user show": "777\n" }).run
    expect(serviceState("systemd", active, home)).toEqual({ state: "running", pid: 777 })
    expect(serviceState("systemd", fake({}, ["systemctl --user is-active"]).run, home)).toEqual({ state: "stopped" })
  })

  it("install writes the unit, reloads, enables and restarts it", () => {
    const { run, calls } = fake()
    installService("systemd", { ...spec, outLog: join(home, "o"), errLog: join(home, "e") }, run, home)
    expect(calls).toEqual([
      "systemctl --user daemon-reload",
      "systemctl --user enable orbit.service",
      "systemctl --user restart orbit.service",
    ])
    expect(readFileSync(serviceFile("systemd", home), "utf8")).toContain("ExecStart=")
  })

  it("remove disables, deletes the unit and reloads", () => {
    mkdirSync(join(home, ".config", "systemd", "user"), { recursive: true })
    writeFileSync(serviceFile("systemd", home), "x")
    const { run, calls } = fake()
    expect(removeService("systemd", run, home)).toBe(true)
    expect(calls).toEqual(["systemctl --user disable --now orbit.service", "systemctl --user daemon-reload"])
    expect(existsSync(serviceFile("systemd", home))).toBe(false)
    expect(removeService("systemd", run, home)).toBe(false)
  })
})

describe("web check", () => {
  let server: Server | null = null
  afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())))

  const listen = () =>
    new Promise<number>((r) => {
      server = createServer((_, res) => res.writeHead(307, { location: "/x" }).end())
      server.listen(0, "127.0.0.1", () => r((server!.address() as { port: number }).port))
    })

  it("any HTTP answer counts, a redirect included; a closed port does not", async () => {
    const port = await listen()
    expect(await webAnswers(port)).toBe(true)
    expect(await waitForWeb(port, 2_000)).toBe(true)
    await new Promise<void>((r) => server!.close(() => r()))
    server = null
    expect(await webAnswers(port, 500)).toBe(false)
    expect(await waitForWeb(port, 600)).toBe(false)
  })
})
