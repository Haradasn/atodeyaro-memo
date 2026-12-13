import { verifyAuthenticationResponse, type AuthenticationResponseJSON } from "@simplewebauthn/server";
import { CHALLENGE_CLEAR_COOKIE, CHALLENGE_COOKIE, readCookie, sessionSetCookie, verifyChallenge } from "@/lib/auth";
import { getDb } from "@/db/client";
import { getPasskey, recordUse, splitTransports } from "@/passkeys/repo";
import { rpOrFail } from "@/passkeys/rp";

const fail = () =>
  Response.json({ error: "unauthorized" }, { status: 401, headers: { "Set-Cookie": CHALLENGE_CLEAR_COOKIE, "Cache-Control": "no-store" } });

export async function POST(req: Request) {
  const rp = rpOrFail(req);
  if (rp instanceof Response) return rp;
  const now = new Date();
  const challenge = verifyChallenge(readCookie(req.headers.get("cookie"), CHALLENGE_COOKIE), "login", now);
  const body: unknown = await req.json().catch(() => null);
  const id = typeof body === "object" && body !== null && "id" in body && typeof body.id === "string" ? body.id : null;
  if (!challenge || !id) return fail();
  try {
    const db = await getDb();
    const stored = await getPasskey(db, id);
    if (!stored) return fail();
    // A rejected assertion is the expected failure: quiet. Anything else (database, config) is logged below.
    const v = await verifyAuthenticationResponse({
      response: body as AuthenticationResponseJSON,
      expectedChallenge: challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.rpID,
      requireUserVerification: true,
      credential: {
        id: stored.id,
        publicKey: new Uint8Array(Buffer.from(stored.publicKey, "base64url")),
        counter: stored.counter,
        transports: splitTransports(stored.transports),
      },
    }).catch(() => null);
    if (!v?.verified) return fail();
    await recordUse(db, stored.id, v.authenticationInfo.newCounter, now);
    const headers = new Headers({ "Cache-Control": "no-store" });
    headers.append("Set-Cookie", sessionSetCookie(now));
    headers.append("Set-Cookie", CHALLENGE_CLEAR_COOKIE);
    return Response.json({ ok: true }, { headers });
  } catch (e) {
    console.error("Passkey login failed:", e);
    return fail();
  }
}
