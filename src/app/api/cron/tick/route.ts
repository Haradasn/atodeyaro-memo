import { getDb } from "@/db/client";
import { MIN_SECRET_LENGTH, secretsMatch } from "@/lib/auth";
import { pushConfigured } from "@/notify/push";
import { runTick } from "@/notify/tick";

export const maxDuration = 60;

/** Called every 15 minutes (Vercel cron, or any scheduler) with `Authorization: Bearer <CRON_SECRET>`. */
async function handle(req: Request) {
  const secret = process.env.CRON_SECRET ?? "";
  const match = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "");
  if (secret.length < MIN_SECRET_LENGTH) {
    console.error(`CRON_SECRET must be at least ${MIN_SECRET_LENGTH} characters`);
    return Response.json({ error: "not_configured" }, { status: 503 });
  }
  if (!match || !secretsMatch(match[1], secret)) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!pushConfigured()) return Response.json({ error: "push_not_configured" }, { status: 503 });
  const result = await runTick(await getDb(), new Date());
  return Response.json(result);
}

export const GET = handle;
export const POST = handle;
