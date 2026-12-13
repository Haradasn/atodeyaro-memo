import { generateAuthenticationOptions } from "@simplewebauthn/server";
import { challengeSetCookie, signChallenge } from "@/lib/auth";
import { rpOrFail } from "@/passkeys/rp";

export async function POST(req: Request) {
  const rp = rpOrFail(req);
  if (rp instanceof Response) return rp;
  const options = await generateAuthenticationOptions({ rpID: rp.rpID, userVerification: "required", allowCredentials: [] });
  return Response.json(options, {
    headers: { "Set-Cookie": challengeSetCookie(signChallenge(options.challenge, "login", new Date())), "Cache-Control": "no-store" },
  });
}
