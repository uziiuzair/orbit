import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir, userInfo } from "node:os"
import { join, resolve } from "node:path"
import { afterAll, afterEach, beforeEach } from "vitest"

// Every test file starts in a throwaway home: ORBIT_HOME and HOME point into a fresh
// temp folder, so nothing a test forgets to isolate can reach the founder's ~/.orbit,
// ~/.claude.json or ~/.claude. `osascript`, `conduit`, `launchctl` and `systemctl` on PATH
// are stubs that refuse, so a test that reaches a real spawn cannot open a Terminal window
// or a Conduit session, or install a real background service.
// A test that points Orbit's home (ORBIT_HOME, else $HOME/.orbit) at the real ~/.orbit fails.

const base = realpathSync(mkdtempSync(join(tmpdir(), "orbit-test-")))
for (const d of ["orbit", "home", "bin"]) mkdirSync(join(base, d))
for (const cmd of ["osascript", "conduit", "launchctl", "systemctl"]) {
  const stub = join(base, "bin", cmd)
  writeFileSync(stub, `#!/bin/sh\necho "${cmd} is stubbed in tests" >&2\nexit 1\n`)
  chmodSync(stub, 0o755)
}
process.env.ORBIT_HOME = join(base, "orbit")
process.env.HOME = join(base, "home")
process.env.PATH = `${join(base, "bin")}:${process.env.PATH ?? ""}`

const realOrbit = resolve(userInfo().homedir, ".orbit")

/** The folder orbitHome() resolves to right now: ORBIT_HOME, else $HOME/.orbit. */
const effectiveOrbit = () => resolve(process.env.ORBIT_HOME ?? join(process.env.HOME ?? userInfo().homedir, ".orbit"))

function guard(when: string): void {
  const home = effectiveOrbit()
  if (home === realOrbit || home.startsWith(realOrbit + "/")) {
    throw new Error(`${when}, Orbit's home is ${home}, the founder's real one; tests must use a temp ORBIT_HOME`)
  }
}

beforeEach(() => guard("before a test"))
afterEach(() => guard("after a test"))

afterAll(() => {
  rmSync(base, { recursive: true, force: true })
})
