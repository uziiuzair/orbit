import { describe, expect, it } from "vitest"
import { DEV_PORT, hostAllowed } from "./host-guard.ts"

describe("hostAllowed", () => {
  const ports = [7400, DEV_PORT]

  it.each(["127.0.0.1:7400", "localhost:7400", "127.0.0.1:7331", "localhost:7331"])("serves %s", (host) => {
    expect(hostAllowed(host, ports)).toBe(true)
  })

  it.each([
    ["a rebound domain", "attacker.example:7400"],
    ["a rebound domain on the dev port", "evil.example:7331"],
    ["another port", "127.0.0.1:8080"],
    ["no port", "127.0.0.1"],
    ["no port, by name", "localhost"],
    ["a lookalike prefix", "127.0.0.1:7400.attacker.example"],
    ["a lookalike suffix", "x127.0.0.1:7400"],
    ["IPv6 loopback", "[::1]:7400"],
    ["0.0.0.0", "0.0.0.0:7400"],
    ["upper case", "LOCALHOST:7400"],
    ["empty", ""],
  ])("refuses %s", (_, host) => {
    expect(hostAllowed(host, ports)).toBe(false)
  })

  it("refuses a request with no Host header", () => {
    expect(hostAllowed(null, ports)).toBe(false)
  })
})
