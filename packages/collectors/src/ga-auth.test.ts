import { mkdtempSync, rmSync, statSync, writeFileSync, mkdirSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { accessToken, connectGa, loadToken, tokenPath, type GaToken } from "./ga-auth.ts"

const FAKE_SECRET = "fake-client-secret-for-tests"
const base: GaToken = { access_token: "at-old", refresh_token: "rt-1", expires_at: 0, client_id: "123.apps.example", account: "123" }

let home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "orbit-ga-"))
  process.env.ORBIT_HOME = home
})
afterEach(() => {
  delete process.env.ORBIT_HOME
  rmSync(home, { recursive: true, force: true })
})

function store(t: GaToken) {
  mkdirSync(join(home, "tokens"), { recursive: true })
  writeFileSync(tokenPath(t.account), JSON.stringify(t))
}
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
}

describe("accessToken", () => {
  it("throws when nothing is connected", async () => {
    await expect(accessToken(vi.fn() as never)).rejects.toThrow("Google Analytics is not connected. Run orbit connect ga")
  })

  it("returns the stored token while valid without calling fetch", async () => {
    store({ ...base, expires_at: Date.now() + 10 * 60_000 })
    const f = vi.fn()
    expect(await accessToken(f as never)).toBe("at-old")
    expect(f).not.toHaveBeenCalled()
  })

  it("refreshes inside the 60s window, persists 0600, and never writes the client secret", async () => {
    store({ ...base, expires_at: Date.now() + 30_000 })
    writeFileSync(join(home, "secrets.env"), `ORBIT_GA_CLIENT_SECRET=${FAKE_SECRET}\n`)
    const f = vi.fn(async () => json({ access_token: "at-new", expires_in: 3600 }))
    expect(await accessToken(f as never)).toBe("at-new")
    const body = new URLSearchParams((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)
    expect(body.get("grant_type")).toBe("refresh_token")
    expect(body.get("client_secret")).toBe(FAKE_SECRET)
    const p = tokenPath("123")
    expect(statSync(p).mode & 0o777).toBe(0o600)
    const saved = readFileSync(p, "utf8")
    expect(saved).not.toContain(FAKE_SECRET)
    expect(loadToken()).toMatchObject({ access_token: "at-new", refresh_token: "rt-1" })
  })

  it("reports Google's error code on a failed refresh", async () => {
    store(base)
    writeFileSync(join(home, "secrets.env"), `ORBIT_GA_CLIENT_SECRET=${FAKE_SECRET}\n`)
    const f = vi.fn(async () => json({ error: "invalid_grant" }, 400))
    await expect(accessToken(f as never)).rejects.toThrow("invalid_grant")
  })
})

describe("connectGa", () => {
  it("runs the loopback flow with PKCE and stores a 0600 token labelled by client id prefix", async () => {
    let authUrl: URL | undefined
    const f = vi.fn(async () => json({ access_token: "at", refresh_token: "rt", expires_in: 3600 }))
    const token = await connectGa({
      clientId: "987-abc.apps.example",
      clientSecret: FAKE_SECRET,
      fetchImpl: f as never,
      open: (url) => {
        authUrl = new URL(url)
        const cb = new URL(authUrl.searchParams.get("redirect_uri")!)
        cb.searchParams.set("code", "auth-code")
        cb.searchParams.set("state", authUrl.searchParams.get("state")!)
        void fetch(cb) // the browser's redirect, against the real loopback server
      },
    })
    expect(authUrl!.origin + authUrl!.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth")
    expect(authUrl!.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/analytics.readonly")
    expect(authUrl!.searchParams.get("access_type")).toBe("offline")
    expect(authUrl!.searchParams.get("prompt")).toBe("consent")
    expect(authUrl!.searchParams.get("code_challenge_method")).toBe("S256")
    expect(authUrl!.searchParams.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)
    const body = new URLSearchParams((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)
    expect(body.get("code")).toBe("auth-code")
    expect(body.get("code_verifier")).toBeTruthy()
    expect(token).toMatchObject({ account: "987", client_id: "987-abc.apps.example", refresh_token: "rt" })
    expect(statSync(tokenPath("987")).mode & 0o777).toBe(0o600)
    expect(readFileSync(tokenPath("987"), "utf8")).not.toContain(FAKE_SECRET)
  })

  it("rejects a callback with the wrong state and stores nothing", async () => {
    const f = vi.fn()
    await expect(
      connectGa({
        clientId: "1.x",
        clientSecret: FAKE_SECRET,
        fetchImpl: f as never,
        open: (url) => {
          const cb = new URL(new URL(url).searchParams.get("redirect_uri")!)
          cb.searchParams.set("code", "c")
          cb.searchParams.set("state", "wrong")
          void fetch(cb)
        },
      }),
    ).rejects.toThrow("state mismatch")
    expect(f).not.toHaveBeenCalled()
    expect(loadToken()).toBeNull()
  })
})
