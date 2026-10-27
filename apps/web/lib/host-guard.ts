// Orbit binds to 127.0.0.1, but a page on any website can still reach it by DNS
// rebinding: its own domain re-pointed at 127.0.0.1, so the browser treats Orbit's
// answers as that site's. The browser always sends the name it thinks it is talking to
// in Host, so only requests addressed to this machine by name and port are served.

/** The port `pnpm dev` and `next start` use (apps/web/package.json). */
export const DEV_PORT = 7331

/** True when Host is exactly 127.0.0.1:<port> or localhost:<port> for an allowed port. */
export function hostAllowed(host: string | null, ports: Iterable<number>): boolean {
  if (!host) return false
  for (const port of ports) {
    if (host === `127.0.0.1:${port}` || host === `localhost:${port}`) return true
  }
  return false
}
