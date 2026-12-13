import { and, eq } from "drizzle-orm";
import { passkeyEpochTag } from "@/lib/auth";
import type { Db } from "@/db/client";
import { passkeys, type Passkey } from "@/db/schema";

/** Passkeys registered under the current SESSION_SECRET (older ones are revoked). */
export const listPasskeys = (db: Db): Promise<Passkey[]> => db.select().from(passkeys).where(eq(passkeys.secretTag, passkeyEpochTag()));

export async function getPasskey(db: Db, id: string): Promise<Passkey | null> {
  const [row] = await db.select().from(passkeys).where(and(eq(passkeys.id, id), eq(passkeys.secretTag, passkeyEpochTag()))).limit(1);
  return row ?? null;
}

export async function addPasskey(
  db: Db,
  p: { id: string; publicKey: string; counter: number; transports: string[]; name: string },
): Promise<void> {
  await db
    .insert(passkeys)
    .values({ id: p.id, publicKey: p.publicKey, counter: p.counter, transports: p.transports.join(","), name: p.name, secretTag: passkeyEpochTag() })
    .onConflictDoNothing();
}

export async function recordUse(db: Db, id: string, counter: number, now: Date): Promise<void> {
  await db.update(passkeys).set({ counter, lastUsedAt: now }).where(eq(passkeys.id, id));
}

export const splitTransports = (s: string): string[] => (s ? s.split(",") : []);
// Counter regressions are judged by verifyAuthenticationResponse itself (rejects when either side is > 0 and received <= stored).
