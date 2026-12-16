import { and, eq, gte, inArray, isNotNull, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { clarifications, memos, notifications, type NotificationKind, type NotificationStatus } from "@/db/schema";
import { notifyCopy } from "@/copy/ja";
import { listOpenMemos } from "@/memos/repo";
import { reasonFor, rerankAll } from "@/ranking/rank";
import { chooseReminders, dueSlot, nightOf, remindAt, type ReminderCandidate } from "./plan";
import { hasSubscriptions, sendToAll, type PushMessage } from "./push";
import { getSettings } from "./settings";
import { atTokyo, tokyoDay } from "./time";

export const MAX_QUESTIONS = 2;
const SOON_LISTED = 2;

/** Inserts the notification's row unless its key exists. Only the caller that got the row may send. */
async function claim(
  db: Db,
  v: { kind: NotificationKind; key: string; memoId?: string; scheduledFor: Date; status?: NotificationStatus; payload?: Record<string, unknown> },
): Promise<string | null> {
  const [row] = await db
    .insert(notifications)
    .values({ kind: v.kind, dedupeKey: v.key, memoId: v.memoId, scheduledFor: v.scheduledFor, status: v.status ?? "sending", payload: v.payload ?? {} })
    .onConflictDoNothing({ target: notifications.dedupeKey })
    .returning({ id: notifications.id });
  return row?.id ?? null;
}

/** Sends a claimed notification. Nothing delivered -> the claim is removed so the next tick tries again. */
async function deliver(db: Db, id: string, msg: PushMessage, now: Date): Promise<boolean> {
  const n = await sendToAll(db, msg, now);
  if (n === 0) {
    await db.delete(notifications).where(eq(notifications.id, id));
    return false;
  }
  await db.update(notifications).set({ status: "sent", sentAt: now }).where(eq(notifications.id, id));
  return true;
}

const reminderKey = (memoId: string, deadline: Date) => `reminder:${memoId}:${deadline.toISOString()}`;

/** Open memos whose reminder time has come, before their deadline, with no reminder row for this deadline yet. */
async function dueReminders(db: Db, now: Date, factor: number) {
  const rows = await db
    .select()
    .from(memos)
    .where(and(eq(memos.status, "open"), isNotNull(memos.deadline), sql`${memos.deadline} > ${now.toISOString()}::timestamptz`));
  const due = rows.filter((m) => remindAt(m.deadline!, m.effortMinutes, factor).getTime() <= now.getTime());
  if (due.length === 0) return [];
  const keys = due.map((m) => reminderKey(m.id, m.deadline!));
  const taken = new Set(
    (await db.select({ k: notifications.dedupeKey }).from(notifications).where(inArray(notifications.dedupeKey, keys))).map((r) => r.k),
  );
  return due.filter((m) => !taken.has(reminderKey(m.id, m.deadline!)));
}

/** Questions the night review would ask (an estimate for the notification text; the review decides). */
export async function askableQuestions(db: Db): Promise<number> {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(memos)
    .leftJoin(clarifications, eq(clarifications.memoId, memos.id))
    .where(
      and(
        eq(memos.status, "open"),
        isNotNull(memos.clarifyQuestion),
        sql`(${clarifications.id} is null or ${clarifications.status} = 'pending')`,
      ),
    );
  return Math.min(MAX_QUESTIONS, r.n);
}

export type TickResult = { morning: boolean; night: boolean; reminders: number; merged: number };

/** Runs every 15 minutes. Decides and sends the morning, night and deadline notifications that are due. */
export async function runTick(db: Db, now: Date): Promise<TickResult> {
  const result: TickResult = { morning: false, night: false, reminders: 0, merged: 0 };
  if (!(await hasSubscriptions(db))) return result;
  const s = await getSettings(db);

  // Morning: re-sort, then today's three (and the reminders waiting for the morning).
  const morning = dueSlot(now, s.morningTime);
  if (morning) {
    const key = `morning:${morning.day}`;
    const [exists] = await db.select({ id: notifications.id }).from(notifications).where(eq(notifications.dedupeKey, key));
    if (!exists) {
      await rerankAll(db, now);
      const open = await listOpenMemos(db);
      const soon = await dueReminders(db, now, s.reminderFactor);
      const id = await claim(db, { kind: "morning", key, scheduledFor: morning.at, payload: { empty: open.length === 0 } });
      if (id && open.length === 0) {
        await db.update(notifications).set({ status: "sent" }).where(eq(notifications.id, id)); // nothing to say today
      } else if (id) {
        const lines = open.slice(0, 3).map((m, i) => notifyCopy.morningLine(i, m.title ?? m.rawText));
        if (soon.length > 0) {
          lines.push(notifyCopy.morningSoon(soon.slice(0, SOON_LISTED).map((m) => m.title ?? m.rawText), soon.length - SOON_LISTED));
        }
        result.morning = await deliver(db, id, { title: notifyCopy.morningTitle, body: lines.join("\n"), url: "/", tag: "morning" }, now);
        if (result.morning) {
          for (const m of soon) {
            await claim(db, { kind: "reminder", key: reminderKey(m.id, m.deadline!), memoId: m.id, scheduledFor: now, status: "merged" });
            result.merged++;
          }
        }
      }
    }
  }

  // Deadline reminders, within the daily cap.
  const due = await dueReminders(db, now, s.reminderFactor);
  if (due.length > 0) {
    const dayStart = atTokyo(tokyoDay(now), "00:00");
    const [sent] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(notifications)
      .where(and(eq(notifications.kind, "reminder"), eq(notifications.status, "sent"), gte(notifications.sentAt, dayStart)));
    const byId = new Map(due.map((m) => [m.id, m]));
    const candidates: ReminderCandidate[] = due.map((m) => ({ memoId: m.id, deadline: m.deadline!, effortMinutes: m.effortMinutes }));
    const { send } = chooseReminders(candidates, {
      now,
      morning: s.morningTime,
      night: s.nightTime,
      dailyCap: s.dailyCap,
      remindersSentToday: sent.n,
    });
    for (const c of send) {
      const m = byId.get(c.memoId)!;
      const id = await claim(db, { kind: "reminder", key: reminderKey(m.id, c.deadline), memoId: m.id, scheduledFor: now, payload: { deadline: c.deadline.toISOString() } });
      if (!id) continue;
      const msg = {
        title: notifyCopy.reminderTitle,
        body: notifyCopy.reminderBody(m.title ?? m.rawText, reasonFor(m, now)),
        url: `/?memo=${m.id}`,
        tag: `reminder-${m.id}`,
      };
      if (await deliver(db, id, msg, now)) result.reminders++;
    }
  }

  // Night review.
  const night = dueSlot(now, s.nightTime);
  if (night) {
    const id = await claim(db, { kind: "night", key: `night:${nightOf(night, s.nightTime)}`, scheduledFor: night.at });
    if (id) {
      const questions = await askableQuestions(db);
      const open = (await listOpenMemos(db)).length;
      if (questions === 0 && open === 0) {
        await db.update(notifications).set({ status: "sent" }).where(eq(notifications.id, id));
      } else {
        result.night = await deliver(db, id, { title: notifyCopy.nightTitle, body: notifyCopy.nightBody(questions), url: "/review", tag: "night" }, now);
      }
    }
  }
  return result;
}
