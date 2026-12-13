import { SESSION_COOKIE } from "@/lib/auth";

// Sessions are stateless signed tokens, so logging out only clears the cookie on this device.
// It needs no session itself (idempotent), and src/proxy.ts already leaves /api/* alone.
export async function POST() {
  const cookie = `${SESSION_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;
  return Response.json({ ok: true }, { status: 200, headers: { "Set-Cookie": cookie } });
}
