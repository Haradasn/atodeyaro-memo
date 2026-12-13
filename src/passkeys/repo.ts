import { eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { passkeys, type Passkey } from "@/db/schema";

export const listPasskeys = (db: Db): Promise<Passkey[]> => db.select().from(passkeys);

export async function getPasskey(db: Db, id: string): Promise<Passkey | null> {
  const [row] = await db.select().from(passkeys).where(eq(passkeys.id, id)).limit(1);
  return row ?? null;
}

export async function addPasskey(
  db: Db,
  p: { id: string; publicKey: string; counter: number; transports: string[]; name: string },
): Promise<void> {
  await db
    .insert(passkeys)
    .values({ id: p.id, publicKey: p.publicKey, counter: p.counter, transports: p.transports.join(","), name: p.name })
    .onConflictDoNothing();
}

export async function recordUse(db: Db, id: string, counter: number, now: Date): Promise<void> {
  await db.update(passkeys).set({ counter, lastUsedAt: now }).where(eq(passkeys.id, id));
}

export const splitTransports = (s: string): string[] => (s ? s.split(",") : []);

/** Apple passkeys always report 0, so a regression only counts when both sides are real counters. */
export const counterRegressed = (stored: number, received: number): boolean => stored > 0 && received > 0 && received <= stored;
