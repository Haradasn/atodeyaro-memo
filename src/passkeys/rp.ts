import { CHALLENGE_CLEAR_COOKIE } from "@/lib/auth";

export const RP_NAME = "あとでやろメモ";

export type Rp = { rpID: string; origin: string };

/**
 * Where passkeys are valid. APP_ORIGIN wins; the request's Origin is trusted only outside production
 * (dev and tests). In production without APP_ORIGIN this returns null and the caller fails closed.
 */
export function resolveRp(req: Request): Rp | null {
  const raw = process.env.APP_ORIGIN || (process.env.NODE_ENV !== "production" ? req.headers.get("origin") : null);
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return { rpID: url.hostname, origin: url.origin };
  } catch {
    return null;
  }
}

export function rpOrFail(req: Request): Rp | Response {
  const rp = resolveRp(req);
  if (rp) return rp;
  console.error("Passkeys refused: APP_ORIGIN is not set (or not a valid URL). Set it to the site's origin, e.g. https://example.vercel.app");
  return Response.json({ error: "server_misconfigured" }, { status: 500, headers: { "Set-Cookie": CHALLENGE_CLEAR_COOKIE } });
}
