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

function readCookie(header: string | null, name: string): string | undefined {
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
