import { NextResponse, type NextRequest } from "next/server"
import { loadConfig } from "@orbit/daemon/config"
import { DEV_PORT, hostAllowed } from "./lib/host-guard"

// Refuses any request not addressed to this machine by name (see lib/host-guard.ts).
// Runs on Node so it can read the configured port.

let ports: Set<number> | null = null

function allowedPorts(): Set<number> {
  if (ports) return ports
  const out = new Set<number>([DEV_PORT])
  try {
    out.add(loadConfig().port)
  } catch {
    // A config that does not load leaves the default; the daemon would not start on it either.
  }
  const env = Number(process.env.PORT)
  if (Number.isInteger(env) && env > 0) out.add(env)
  ports = out
  return out
}

export function middleware(req: NextRequest): NextResponse {
  if (hostAllowed(req.headers.get("host"), allowedPorts())) return NextResponse.next()
  return new NextResponse("Forbidden: Orbit only answers on 127.0.0.1 and localhost.\n", { status: 403, headers: { "content-type": "text/plain" } })
}

export const config = { runtime: "nodejs" }
