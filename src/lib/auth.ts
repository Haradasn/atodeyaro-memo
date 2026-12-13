import { createHmac, timingSafeEqual } from "node:crypto";

export const MIN_PASSWORD_LENGTH = 16;
export const MIN_SECRET_LENGTH = 32;

export const SESSION_COOKIE = "session";
export const SESSION_MAX_AGE_SECONDS = 180 * 24 * 60 * 60; // 15552000
const SESSION_MAX_AGE_MS = SESSION_MAX_AGE_SECONDS * 1000;

function hmac(value: string, secret: string): Buffer {
  return createHmac("sha256", secret).update(value).digest();
}

function safeEqual(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Token format: `<issuedAtMs>.<hex hmac-sha256 of issuedAtMs>`. Throws if SESSION_SECRET is unset. */
export function signSession(now: Date): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("SESSION_SECRET is not set");
  const issuedAt = String(now.getTime());
  return `${issuedAt}.${hmac(issuedAt, secret).toString("hex")}`;
}

/** Never throws: anything malformed, expired, or unverifiable is simply "not valid". */
export function verifySession(token: string | undefined, now: Date): boolean {
  const secret = process.env.SESSION_SECRET;
  if (!secret || !token) return false;
  const [issuedAt, sig, ...rest] = token.split(".");
  if (rest.length > 0 || !issuedAt || !sig || !/^\d+$/.test(issuedAt) || !/^[0-9a-f]+$/.test(sig)) return false;
  if (!safeEqual(Buffer.from(sig, "hex"), hmac(issuedAt, secret))) return false;
  const age = now.getTime() - Number(issuedAt);
  return age >= 0 && age <= SESSION_MAX_AGE_MS;
}

/** Constant-time string comparison (compares fixed-length digests, so length does not leak). */
export function secretsMatch(a: string, b: string): boolean {
  return safeEqual(hmac(a, "compare"), hmac(b, "compare"));
}

export function readCookie(header: string | null, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

export function isAuthorized(req: Request): boolean {
  const apiToken = process.env.API_TOKEN;
  const match = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "");
  if (apiToken && apiToken.length >= MIN_SECRET_LENGTH && match && secretsMatch(match[1], apiToken)) return true;
  return verifySession(readCookie(req.headers.get("cookie"), SESSION_COOKIE), new Date());
}

/** The `Set-Cookie` value for a fresh login session (password and passkey logins both use it). */
export function sessionSetCookie(now: Date): string {
  return `${SESSION_COOKIE}=${signSession(now)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}`;
}

export const CHALLENGE_COOKIE = "pk_chal";
export const CHALLENGE_MAX_AGE_SECONDS = 300;
export type ChallengePurpose = "register" | "login";

/** Token format: `<base64url json {challenge, purpose, exp}>.<hex hmac-sha256 of that base64url>`. */
export function signChallenge(challenge: string, purpose: ChallengePurpose, now: Date): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("SESSION_SECRET is not set");
  const exp = now.getTime() + CHALLENGE_MAX_AGE_SECONDS * 1000;
  const body = Buffer.from(JSON.stringify({ challenge, purpose, exp })).toString("base64url");
  return `${body}.${hmac(`challenge:${body}`, secret).toString("hex")}`;
}

/** The challenge if the token is genuine, unexpired and made for this purpose; otherwise null. Never throws. */
export function verifyChallenge(token: string | undefined, purpose: ChallengePurpose, now: Date): string | null {
  const secret = process.env.SESSION_SECRET;
  if (!secret || !token) return null;
  const [body, sig, ...rest] = token.split(".");
  if (rest.length > 0 || !body || !sig || !/^[0-9a-f]+$/.test(sig) || !/^[A-Za-z0-9_-]+$/.test(body)) return null;
  if (!safeEqual(Buffer.from(sig, "hex"), hmac(`challenge:${body}`, secret))) return null;
  try {
    const v: unknown = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (typeof v !== "object" || v === null) return null;
    const { challenge, purpose: p, exp } = v as Record<string, unknown>;
    if (typeof challenge !== "string" || p !== purpose || typeof exp !== "number" || now.getTime() > exp) return null;
    return challenge;
  } catch {
    return null;
  }
}

export function challengeSetCookie(token: string): string {
  return `${CHALLENGE_COOKIE}=${token}; HttpOnly; Secure; SameSite=Strict; Path=/api/passkeys; Max-Age=${CHALLENGE_MAX_AGE_SECONDS}`;
}

export const CHALLENGE_CLEAR_COOKIE = `${CHALLENGE_COOKIE}=; HttpOnly; Secure; SameSite=Strict; Path=/api/passkeys; Max-Age=0`;

/** A signed-in browser session only: no Bearer API_TOKEN. For actions a leaked token must not be able to do. */
export function hasSession(req: Request): boolean {
  return verifySession(readCookie(req.headers.get("cookie"), SESSION_COOKIE), new Date());
}

/**
 * Ties a passkey to the current SESSION_SECRET: rotating the secret (the "log everyone out" switch)
 * also disables passkeys registered under the old one. Throws if SESSION_SECRET is unset.
 */
export function passkeyEpochTag(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("SESSION_SECRET is not set");
  return hmac("passkey-epoch", secret).toString("hex").slice(0, 16);
}
