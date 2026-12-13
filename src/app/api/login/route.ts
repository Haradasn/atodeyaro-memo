import { SESSION_COOKIE, SESSION_MAX_AGE_SECONDS, secretsMatch, signSession } from "@/lib/auth";

export async function POST(req: Request) {
  const expected = process.env.APP_PASSWORD;
  if (!expected) throw new Error("APP_PASSWORD is not set");
  if (!process.env.SESSION_SECRET) throw new Error("SESSION_SECRET is not set");

  const body: unknown = await req.json().catch(() => null);
  const password =
    typeof body === "object" && body !== null && "password" in body && typeof body.password === "string"
      ? body.password
      : "";

  if (!secretsMatch(password, expected)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  const cookie = `${SESSION_COOKIE}=${signSession(new Date())}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}`;
  return Response.json({ ok: true }, { status: 200, headers: { "Set-Cookie": cookie } });
}
