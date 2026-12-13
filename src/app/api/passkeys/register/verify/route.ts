import { verifyRegistrationResponse, type RegistrationResponseJSON } from "@simplewebauthn/server";
import { CHALLENGE_CLEAR_COOKIE, CHALLENGE_COOKIE, hasSession, readCookie, verifyChallenge } from "@/lib/auth";
import { getDb } from "@/db/client";
import { addPasskey } from "@/passkeys/repo";
import { rpOrFail } from "@/passkeys/rp";

const reply = (body: unknown, status: number) =>
  Response.json(body, { status, headers: { "Set-Cookie": CHALLENGE_CLEAR_COOKIE, "Cache-Control": "no-store" } });

export async function POST(req: Request) {
  if (!hasSession(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const rp = rpOrFail(req);
  if (rp instanceof Response) return rp;
  const challenge = verifyChallenge(readCookie(req.headers.get("cookie"), CHALLENGE_COOKIE), "register", new Date());
  const body: unknown = await req.json().catch(() => null);
  if (!challenge || typeof body !== "object" || body === null) return reply({ error: "invalid" }, 400);
  try {
    // A rejected attestation is the expected failure: quiet. Anything else (database, config) is logged below.
    const v = await verifyRegistrationResponse({
      response: body as RegistrationResponseJSON,
      expectedChallenge: challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.rpID,
      requireUserVerification: true,
    }).catch(() => null);
    if (!v?.verified) return reply({ error: "invalid" }, 400);
    const c = v.registrationInfo.credential;
    await addPasskey(await getDb(), {
      id: c.id,
      publicKey: Buffer.from(c.publicKey).toString("base64url"),
      counter: c.counter,
      transports: c.transports ?? [],
      name: "",
    });
    return reply({ ok: true }, 200);
  } catch (e) {
    console.error("Passkey registration failed:", e);
    return reply({ error: "invalid" }, 400);
  }
}
