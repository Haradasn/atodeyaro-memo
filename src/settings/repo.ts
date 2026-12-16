import { and, desc, eq, ne } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/db/client";
import { clarifications, events, memoNotes, memos, passkeys, settings } from "@/db/schema";
import { listPasskeys } from "@/passkeys/repo";
import { getSettings } from "@/notify/settings";

export const DAILY_CAP_MIN = 2;
export const DAILY_CAP_MAX = 5;

/** HH:MM on a quarter hour: the tick runs every 15 minutes, so any other time would never be hit exactly. */
const quarterHour = z.string().regex(/^([01]\d|2[0-3]):(00|15|30|45)$/);

export const settingsPatchSchema = z
  .strictObject({
    morningTime: quarterHour,
    nightTime: quarterHour,
    dailyCap: z.number().int().min(DAILY_CAP_MIN).max(DAILY_CAP_MAX),
  })
  .partial()
  .refine((p) => Object.keys(p).length > 0)
  .refine((p) => p.morningTime === undefined || p.morningTime !== p.nightTime);

export type SettingsPatch = z.infer<typeof settingsPatchSchema>;
export type SettingsDTO = { morningTime: string; nightTime: string; dailyCap: number };

const dto = (s: { morningTime: string; nightTime: string; dailyCap: number }): SettingsDTO => ({
  morningTime: s.morningTime,
  nightTime: s.nightTime,
  dailyCap: s.dailyCap,
});

export async function readSettings(db: Db): Promise<SettingsDTO> {
  return dto(await getSettings(db));
}

/**
 * One UPDATE. Morning and night must differ, judged against the stored value of the one not being sent, inside the
 * same statement (so two quick changes cannot both pass). Null when that rule refuses the change.
 */
export async function updateSettings(db: Db, patch: SettingsPatch): Promise<SettingsDTO | null> {
  await getSettings(db);
  const differs = [
    patch.morningTime !== undefined && patch.nightTime === undefined ? ne(settings.nightTime, patch.morningTime) : undefined,
    patch.nightTime !== undefined && patch.morningTime === undefined ? ne(settings.morningTime, patch.nightTime) : undefined,
  ];
  const [row] = await db
    .update(settings)
    .set(patch)
    .where(and(eq(settings.id, 1), ...differs))
    .returning();
  return row ? dto(row) : null;
}

export type PasskeyDTO = { id: string; name: string; createdAt: string; lastUsedAt: string | null };

export async function settingsOverview(db: Db) {
  const [shortcut] = await db.select({ at: memos.createdAt }).from(memos).where(eq(memos.source, "shortcut")).orderBy(desc(memos.createdAt)).limit(1);
  const keys = (await listPasskeys(db)).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
  return {
    settings: await readSettings(db),
    shortcutLastAt: shortcut?.at.toISOString() ?? null,
    passkeys: keys.map<PasskeyDTO>((p) => ({ id: p.id, name: p.name, createdAt: p.createdAt.toISOString(), lastUsedAt: p.lastUsedAt?.toISOString() ?? null })),
  };
}

/** Removes a passkey of the current epoch. False when there is none. */
export async function deletePasskey(db: Db, id: string): Promise<boolean> {
  const mine = (await listPasskeys(db)).some((p) => p.id === id);
  if (!mine) return false;
  const gone = await db.delete(passkeys).where(eq(passkeys.id, id)).returning({ id: passkeys.id });
  return gone.length > 0;
}

function withoutKey<T extends { idempotencyKey: string | null }>(row: T): Omit<T, "idempotencyKey"> {
  const copy: Partial<T> = { ...row };
  delete copy.idempotencyKey;
  return copy as Omit<T, "idempotencyKey">;
}

/**
 * Everything the user wrote or decided, as plain data. Left out on purpose: passkeys, push subscriptions,
 * notifications and the idempotency keys (they are credentials or plumbing, not the user's data).
 */
export async function exportData(db: Db, now: Date) {
  const [m, n, e, c, s] = await Promise.all([
    db.select().from(memos).orderBy(memos.createdAt, memos.id),
    db.select().from(memoNotes).orderBy(memoNotes.createdAt, memoNotes.id),
    db.select().from(events).orderBy(events.createdAt, events.id),
    db.select().from(clarifications).orderBy(clarifications.firstAskedOn, clarifications.id),
    getSettings(db),
  ]);
  return {
    version: 1,
    exportedAt: now.toISOString(),
    memos: m.map((x) => withoutKey(x)),
    notes: n.map((x) => withoutKey(x)),
    events: e,
    clarifications: c,
    settings: { morningTime: s.morningTime, nightTime: s.nightTime, dailyCap: s.dailyCap, reminderFactor: s.reminderFactor },
  };
}
