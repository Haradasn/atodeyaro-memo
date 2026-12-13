import { generateRegistrationOptions } from "@simplewebauthn/server";
import { challengeSetCookie, isAuthorized, signChallenge } from "@/lib/auth";
import { getDb } from "@/db/client";
import { listPasskeys, splitTransports } from "@/passkeys/repo";
import { RP_NAME, rpOrFail } from "@/passkeys/rp";

export async function POST(req: Request) {
  if (!isAuthorized(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const rp = rpOrFail(req);
  if (rp instanceof Response) return rp;
  const existing = await listPasskeys(await getDb());
  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID: rp.rpID,
    userName: "me",
    userDisplayName: RP_NAME,
    userID: new TextEncoder().encode("me"),
    attestationType: "none",
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
    excludeCredentials: existing.map((p) => ({ id: p.id, transports: splitTransports(p.transports) })),
  });
  return Response.json(options, {
    headers: { "Set-Cookie": challengeSetCookie(signChallenge(options.challenge, "register", new Date())), "Cache-Control": "no-store" },
  });
}
