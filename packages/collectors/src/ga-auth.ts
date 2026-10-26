import { createHash, randomBytes } from "node:crypto"
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { join } from "node:path"
import { orbitHome } from "@orbit/db"
import { readSecret } from "./secrets.ts"

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
const TOKEN_URL = "https://oauth2.googleapis.com/token"
const SCOPE = "https://www.googleapis.com/auth/analytics.readonly"
const NOT_CONNECTED = "Google Analytics is not connected. Run orbit connect ga"

export interface GaToken {
  access_token: string
  refresh_token: string
  expires_at: number
  client_id: string
  account: string
}

function tokensDir(): string {
  return join(orbitHome(), "tokens")
}

export function tokenPath(account: string): string {
  return join(tokensDir(), `ga-${account}.json`)
}

/** The token file is the only place a token lives; the client secret never goes in it. */
function saveToken(t: GaToken): void {
  mkdirSync(tokensDir(), { recursive: true, mode: 0o700 })
  const p = tokenPath(t.account)
  writeFileSync(p, JSON.stringify(t, null, 2), { mode: 0o600 })
  chmodSync(p, 0o600) // writeFile's mode only applies on create
}

/** First `ga-*.json` in tokens/. One account is all the briefing needs. */
export function loadToken(): GaToken | null {
  let names: string[]
  try {
    names = readdirSync(tokensDir()).filter((n) => /^ga-.+\.json$/.test(n)).sort()
  } catch {
    return null
  }
  if (!names[0]) return null
  return JSON.parse(readFileSync(join(tokensDir(), names[0]), "utf8")) as GaToken
}

/** The userinfo endpoint is out of scope, so the client id prefix labels the account. */
function accountLabel(clientId: string): string {
  return clientId.split(/[-.]/)[0] || "default"
}

interface TokenResponse {
  access_token?: string
  refresh_token?: string
  expires_in?: number
  error?: string
  error_description?: string
}

async function tokenRequest(params: Record<string, string>, fetchImpl: typeof fetch): Promise<TokenResponse> {
  const res = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  })
  const body = (await res.json()) as TokenResponse
  // Report Google's error code only; the body can echo request fields.
  if (!res.ok || !body.access_token) throw new Error(`Google token request failed: ${body.error ?? res.status}`)
  return body
}

/** A valid access token, refreshing (and rewriting the file 0600) when it expires within 60s. */
export async function accessToken(fetchImpl: typeof fetch = fetch): Promise<string> {
  const t = loadToken()
  if (!t) throw new Error(NOT_CONNECTED)
  if (t.expires_at - 60_000 >= Date.now()) return t.access_token
  const clientSecret = readSecret("ORBIT_GA_CLIENT_SECRET")
  if (!clientSecret) throw new Error("ORBIT_GA_CLIENT_SECRET is missing from ~/.orbit/secrets.env")
  const r = await tokenRequest(
    { grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: t.client_id, client_secret: clientSecret },
    fetchImpl,
  )
  // Google omits refresh_token on refresh; keep the one we have.
  const next: GaToken = {
    ...t,
    access_token: r.access_token!,
    refresh_token: r.refresh_token ?? t.refresh_token,
    expires_at: Date.now() + (r.expires_in ?? 3600) * 1000,
  }
  saveToken(next)
  return next.access_token
}

const b64url = (b: Buffer) => b.toString("base64url")

/** Loopback + PKCE sign-in. `fetchImpl` is injectable so tests never reach Google. */
export async function connectGa(opts: {
  clientId: string
  clientSecret: string
  open: (url: string) => void
  fetchImpl?: typeof fetch
}): Promise<GaToken> {
  const verifier = b64url(randomBytes(32))
  const challenge = b64url(createHash("sha256").update(verifier).digest())
  const state = b64url(randomBytes(16))

  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const redirectUri = `http://127.0.0.1:${(server.address() as AddressInfo).port}/callback`

  const code = new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out waiting for Google sign-in")), 5 * 60_000)
    timer.unref()
    server.on("request", (req, res) => {
      const u = new URL(req.url ?? "/", redirectUri)
      if (u.pathname !== "/callback") {
        res.writeHead(404).end()
        return
      }
      const err = u.searchParams.get("error")
      const got = u.searchParams.get("code")
      const ok = !err && !!got && u.searchParams.get("state") === state
      res.writeHead(ok ? 200 : 400, { "content-type": "text/plain" })
      res.end(ok ? "Orbit is connected to Google Analytics. You can close this tab." : "Sign-in failed. Return to the terminal.")
      clearTimeout(timer)
      if (ok) resolve(got!)
      else reject(new Error(`Google sign-in failed: ${err ?? "state mismatch"}`))
    })
  })

  try {
    const url = `${AUTH_URL}?${new URLSearchParams({
      client_id: opts.clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: SCOPE,
      access_type: "offline",
      prompt: "consent",
      code_challenge: challenge,
      code_challenge_method: "S256",
      state,
    })}`
    opts.open(url)
    const r = await tokenRequest(
      {
        grant_type: "authorization_code",
        code: await code,
        redirect_uri: redirectUri,
        client_id: opts.clientId,
        client_secret: opts.clientSecret,
        code_verifier: verifier,
      },
      opts.fetchImpl ?? fetch,
    )
    if (!r.refresh_token) throw new Error("Google returned no refresh token; revoke Orbit's access in your Google account and retry")
    const token: GaToken = {
      access_token: r.access_token!,
      refresh_token: r.refresh_token,
      expires_at: Date.now() + (r.expires_in ?? 3600) * 1000,
      client_id: opts.clientId,
      account: accountLabel(opts.clientId),
    }
    saveToken(token)
    return token
  } finally {
    server.close()
    server.closeAllConnections()
  }
}
