// "Sign in with d1v" (OIDC authorization code + PKCE) — server side.
//
// Enabled when the project has the d1v login integration turned on, which injects
// D1V_OAUTH_ISSUER / D1V_OAUTH_CLIENT_ID / D1V_OAUTH_CLIENT_SECRET / D1V_OAUTH_APP_ORIGINS.
// After a successful callback the app issues its OWN existing `auth-token` cookie, so
// `/api/auth/me` and the rest of the app do not change.
//
// No extra dependencies: the ES256 id_token is verified with Node's WebCrypto.
import { createHash, randomBytes, webcrypto } from "node:crypto";
import jwt from "jsonwebtoken";
import { env } from "~/utils/env.server";

export const D1V_CALLBACK_PATH = "/api/auth/d1v/callback";
export const D1V_START_PATH = "/api/auth/d1v/start";
const STATE_COOKIE = "d1v_oauth";
const STATE_AUDIENCE = "d1v-oauth-state";
const STATE_TTL_SECONDS = 600;
const CLOCK_SKEW_SECONDS = 60;
const DISCOVERY_TTL_MS = 60 * 60 * 1000;
const JWKS_TTL_MS = 10 * 60 * 1000;
const ALLOWED_PROMPTS = new Set(["login", "consent", "select_account"]);

export interface D1vIdTokenClaims {
  iss: string;
  sub: string;
  aud: string | string[];
  exp: number;
  iat: number;
  nonce?: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  preferred_username?: string;
  picture?: string;
}

export type D1vAuthErrorCode =
  | "not_configured"
  | "access_denied"
  | "invalid_state"
  | "invalid_issuer"
  | "token_exchange_failed"
  | "invalid_id_token";

export class D1vAuthError extends Error {
  constructor(
    public code: D1vAuthErrorCode,
    message?: string,
  ) {
    super(message ?? code);
  }
}

interface D1vConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  origins: string[];
}

function config(): D1vConfig | null {
  const issuer = (env.D1V_OAUTH_ISSUER ?? "").replace(/\/+$/, "");
  const clientId = env.D1V_OAUTH_CLIENT_ID ?? "";
  const clientSecret = env.D1V_OAUTH_CLIENT_SECRET ?? "";
  if (!issuer || !clientId || !clientSecret) return null;
  const origins = (env.D1V_OAUTH_APP_ORIGINS ?? "")
    .split(",")
    .map((item) => item.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  return { issuer, clientId, clientSecret, origins };
}

export function isD1vLoginEnabled(): boolean {
  return config() !== null;
}

/** Only same-site relative paths are allowed as post-login destinations (no open redirects). */
export function safeReturnTo(raw: string | null | undefined, fallback = "/"): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) return fallback;
  return raw;
}

function isLocalHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

function publicUrl(request: Request): URL {
  const url = new URL(request.url);
  const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  if (forwardedHost) url.host = forwardedHost;
  if (forwardedProto === "https" || forwardedProto === "http") url.protocol = `${forwardedProto}:`;
  return url;
}

function b64url(buffer: Buffer): string {
  return buffer.toString("base64url");
}

function randomToken(bytes = 32): string {
  return b64url(randomBytes(bytes));
}

function cookieValue(request: Request, name: string): string | null {
  const header = request.headers.get("Cookie");
  if (!header) return null;
  for (const part of header.split(/;\s*/)) {
    const [key, ...rest] = part.split("=");
    if (key === name) return rest.join("=") || null;
  }
  return null;
}

function stateCookie(value: string, maxAge: number, secure: boolean): string {
  return `${STATE_COOKIE}=${value}; HttpOnly; Path=/api/auth/d1v; SameSite=Lax; Max-Age=${maxAge};${secure ? " Secure;" : ""}`;
}

export function clearD1vStateCookie(request: Request): string {
  return stateCookie("", 0, publicUrl(request).protocol === "https:");
}

// ---------------------------------------------------------------- discovery & JWKS

interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
}

type Jwk = { kty?: string; crv?: string; x?: string; y?: string; kid?: string };

let discoveryCache: { issuer: string; at: number; value: Discovery } | null = null;
let jwksCache: { uri: string; at: number; keys: Jwk[] } | null = null;

async function discovery(issuer: string): Promise<Discovery> {
  if (discoveryCache && discoveryCache.issuer === issuer && Date.now() - discoveryCache.at < DISCOVERY_TTL_MS) {
    return discoveryCache.value;
  }
  const resp = await fetch(`${issuer}/.well-known/openid-configuration`, {
    headers: { Accept: "application/json" },
  });
  if (!resp.ok) throw new Error(`d1v discovery failed: ${resp.status}`);
  const value = (await resp.json()) as Discovery;
  if (String(value.issuer).replace(/\/+$/, "") !== issuer) throw new D1vAuthError("invalid_issuer");
  discoveryCache = { issuer, at: Date.now(), value };
  return value;
}

async function signingKey(jwksUri: string, kid: string | undefined): Promise<Jwk | null> {
  for (const force of [false, true]) {
    if (force || !jwksCache || jwksCache.uri !== jwksUri || Date.now() - jwksCache.at > JWKS_TTL_MS) {
      const resp = await fetch(jwksUri, { headers: { Accept: "application/json" } });
      if (!resp.ok) throw new Error(`d1v jwks failed: ${resp.status}`);
      const body = (await resp.json()) as { keys?: Jwk[] };
      jwksCache = { uri: jwksUri, at: Date.now(), keys: body.keys ?? [] };
    }
    const key = jwksCache.keys.find((k) => !kid || k.kid === kid);
    if (key) return key;
    // Unknown kid: refetch once in case d1v rotated its signing key.
  }
  return null;
}

async function verifyIdToken(
  idToken: string,
  opts: { issuer: string; jwksUri: string; clientId: string; nonce: string },
): Promise<D1vIdTokenClaims> {
  const parts = idToken.split(".");
  if (parts.length !== 3) throw new D1vAuthError("invalid_id_token", "malformed");
  const [rawHeader, rawPayload, rawSignature] = parts;
  const header = JSON.parse(Buffer.from(rawHeader, "base64url").toString("utf8")) as { alg?: string; kid?: string };
  if (header.alg !== "ES256") throw new D1vAuthError("invalid_id_token", "unexpected alg");
  const jwk = await signingKey(opts.jwksUri, header.kid);
  if (!jwk) throw new D1vAuthError("invalid_id_token", "unknown signing key");
  const key = await webcrypto.subtle.importKey(
    "jwk",
    { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  // JWS ES256 signatures are raw r||s, which is the format WebCrypto expects.
  const valid = await webcrypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    Buffer.from(rawSignature, "base64url"),
    Buffer.from(`${rawHeader}.${rawPayload}`),
  );
  if (!valid) throw new D1vAuthError("invalid_id_token", "bad signature");

  const claims = JSON.parse(Buffer.from(rawPayload, "base64url").toString("utf8")) as D1vIdTokenClaims;
  const now = Math.floor(Date.now() / 1000);
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (String(claims.iss).replace(/\/+$/, "") !== opts.issuer) throw new D1vAuthError("invalid_id_token", "iss");
  if (!audiences.includes(opts.clientId)) throw new D1vAuthError("invalid_id_token", "aud");
  if (typeof claims.exp !== "number" || claims.exp + CLOCK_SKEW_SECONDS < now) {
    throw new D1vAuthError("invalid_id_token", "expired");
  }
  if (claims.nonce !== opts.nonce) throw new D1vAuthError("invalid_id_token", "nonce");
  if (!claims.sub) throw new D1vAuthError("invalid_id_token", "sub");
  return claims;
}

// ---------------------------------------------------------------- start

interface StatePayload {
  state: string;
  nonce: string;
  verifier: string;
  returnTo: string;
  redirectUri: string;
}

/** GET /api/auth/d1v/start?returnTo=/somewhere[&prompt=login] */
export async function startD1vLogin(request: Request): Promise<Response> {
  const cfg = config();
  if (!cfg) throw new D1vAuthError("not_configured");
  const current = publicUrl(request);
  const params = new URL(request.url).searchParams;
  const returnTo = safeReturnTo(params.get("returnTo"));

  // Only registered origins can receive the callback. On any other origin (for example a
  // random *.vercel.app deployment URL) restart the flow on the canonical origin, so the
  // state cookie and the final auth-token cookie both live there.
  if (cfg.origins.length > 0 && !cfg.origins.includes(current.origin) && !isLocalHost(current.hostname)) {
    const restart = new URL(D1V_START_PATH, cfg.origins[0]);
    restart.search = params.toString();
    return new Response(null, { status: 302, headers: { Location: restart.toString() } });
  }

  const meta = await discovery(cfg.issuer);
  const state = randomToken();
  const nonce = randomToken();
  const verifier = randomToken(48);
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const redirectUri = `${current.origin}${D1V_CALLBACK_PATH}`;

  const authorize = new URL(meta.authorization_endpoint);
  authorize.search = new URLSearchParams({
    response_type: "code",
    client_id: cfg.clientId,
    redirect_uri: redirectUri,
    scope: "openid profile email",
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();
  const prompt = params.get("prompt");
  if (prompt && ALLOWED_PROMPTS.has(prompt)) authorize.searchParams.set("prompt", prompt);

  const payload: StatePayload = { state, nonce, verifier, returnTo, redirectUri };
  const signed = jwt.sign(payload, env.JWT_SECRET, { expiresIn: STATE_TTL_SECONDS, audience: STATE_AUDIENCE });
  return new Response(null, {
    status: 302,
    headers: {
      Location: authorize.toString(),
      "Set-Cookie": stateCookie(signed, STATE_TTL_SECONDS, current.protocol === "https:"),
      "Cache-Control": "no-store",
    },
  });
}

// ---------------------------------------------------------------- callback

/** Validates the callback and returns the verified id_token claims. Throws D1vAuthError. */
export async function completeD1vLogin(
  request: Request,
): Promise<{ claims: D1vIdTokenClaims; returnTo: string }> {
  const cfg = config();
  if (!cfg) throw new D1vAuthError("not_configured");
  const params = new URL(request.url).searchParams;

  let saved: StatePayload;
  try {
    saved = jwt.verify(cookieValue(request, STATE_COOKIE) ?? "", env.JWT_SECRET, {
      audience: STATE_AUDIENCE,
    }) as unknown as StatePayload;
  } catch {
    throw new D1vAuthError("invalid_state");
  }
  if (!params.get("state") || params.get("state") !== saved.state) throw new D1vAuthError("invalid_state");

  const iss = params.get("iss");
  if (iss && iss.replace(/\/+$/, "") !== cfg.issuer) throw new D1vAuthError("invalid_issuer");
  const error = params.get("error");
  if (error) throw new D1vAuthError(error === "access_denied" ? "access_denied" : "token_exchange_failed", error);
  const code = params.get("code");
  if (!code) throw new D1vAuthError("invalid_state");

  const meta = await discovery(cfg.issuer);
  // client_secret_basic: RFC 6749 §2.3.1 form-encodes the id and secret before base64.
  const basic = Buffer.from(
    `${encodeURIComponent(cfg.clientId)}:${encodeURIComponent(cfg.clientSecret)}`,
  ).toString("base64");
  const resp = await fetch(meta.token_endpoint, {
    method: "POST",
    headers: {
      Authorization: `Basic ${basic}`,
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: saved.redirectUri,
      code_verifier: saved.verifier,
    }).toString(),
  });
  const body = (await resp.json().catch(() => ({}))) as { id_token?: string; error?: string };
  if (!resp.ok || !body.id_token) {
    throw new D1vAuthError("token_exchange_failed", body.error ?? `status ${resp.status}`);
  }
  const claims = await verifyIdToken(body.id_token, {
    issuer: cfg.issuer,
    jwksUri: meta.jwks_uri,
    clientId: cfg.clientId,
    nonce: saved.nonce,
  });
  return { claims, returnTo: saved.returnTo };
}
