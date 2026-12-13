import { eq, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { pushSubscriptions } from "@/db/schema";

export type PushMessage = { title: string; body: string; url: string; tag: string };
export type PushTarget = { endpoint: string; keys: { p256dh: string; auth: string } };
/** Resolves on delivery; rejects with an error carrying `statusCode` (like web-push's WebPushError). */
export type PushSender = (target: PushTarget, payload: string) => Promise<void>;

/** A subscription that failed this many times in a row (other than 404/410) is dropped. */
const MAX_FAILURES = 5;
const TTL_SECONDS = 6 * 3600;

export function vapidConfig(): { publicKey: string; privateKey: string; subject: string } | null {
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  const subject = process.env.VAPID_SUBJECT?.trim() || process.env.APP_ORIGIN?.trim() || "";
  if (!publicKey || !privateKey || !/^(mailto:|https:\/\/)/.test(subject)) return null;
  return { publicKey, privateKey, subject };
}

let testSender: PushSender | undefined;
export function setPushSenderForTests(s: PushSender | undefined) {
  testSender = s;
}

function sender(): PushSender | null {
  if (testSender) return testSender;
  const vapid = vapidConfig();
  if (!vapid) return null;
  return async (target, payload) => {
    const webpush = await import("web-push");
    await webpush.sendNotification(target, payload, {
      vapidDetails: vapid,
      TTL: TTL_SECONDS,
      urgency: "normal",
    });
  };
}

export const pushConfigured = () => sender() !== null;

export async function hasSubscriptions(db: Db): Promise<boolean> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(pushSubscriptions);
  return r.n > 0;
}

/**
 * Sends to every registered device. Returns how many accepted it. 404/410 (the device unsubscribed) removes the
 * subscription at once; other failures count up and remove it after MAX_FAILURES in a row.
 */
export async function sendToAll(db: Db, msg: PushMessage, now: Date): Promise<number> {
  const send = sender();
  if (!send) return 0;
  const subs = await db.select().from(pushSubscriptions);
  const payload = JSON.stringify(msg);
  const results = await Promise.allSettled(
    subs.map((s) => send({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload)),
  );
  let delivered = 0;
  for (const [i, r] of results.entries()) {
    const sub = subs[i];
    if (r.status === "fulfilled") {
      delivered++;
      await db.update(pushSubscriptions).set({ lastSuccessAt: now, failures: 0 }).where(eq(pushSubscriptions.id, sub.id));
      continue;
    }
    const status = (r.reason as { statusCode?: number } | null)?.statusCode;
    console.error("push failed", status ?? (r.reason as Error)?.name);
    if (status === 404 || status === 410 || sub.failures + 1 >= MAX_FAILURES) {
      await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, sub.id));
    } else {
      await db
        .update(pushSubscriptions)
        .set({ failures: sql`${pushSubscriptions.failures} + 1` })
        .where(eq(pushSubscriptions.id, sub.id));
    }
  }
  return delivered;
}

export async function saveSubscription(db: Db, target: PushTarget): Promise<void> {
  await db
    .insert(pushSubscriptions)
    .values({ endpoint: target.endpoint, p256dh: target.keys.p256dh, auth: target.keys.auth })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: { p256dh: target.keys.p256dh, auth: target.keys.auth, failures: 0 },
    });
}

export async function deleteSubscription(db: Db, endpoint: string): Promise<void> {
  await db.delete(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint));
}
