import { eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { settings, type Settings } from "@/db/schema";

/** The settings row, created with the defaults on first use. */
export async function getSettings(db: Db): Promise<Settings> {
  const [row] = await db.select().from(settings).where(eq(settings.id, 1));
  if (row) return row;
  await db.insert(settings).values({ id: 1 }).onConflictDoNothing();
  const [created] = await db.select().from(settings).where(eq(settings.id, 1));
  return created;
}

export async function setReminderFactor(db: Db, factor: number): Promise<void> {
  await getSettings(db);
  await db.update(settings).set({ reminderFactor: factor }).where(eq(settings.id, 1));
}
