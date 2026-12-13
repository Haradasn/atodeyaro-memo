import { and, asc, eq, lt, lte, or } from "drizzle-orm";
import { after } from "next/server";
import { getDb } from "@/db/client";
import { memos } from "@/db/schema";
import { currentOrganizer, organizeMemo } from "@/ai/run";

export const STALE_PENDING_MS = 60_000;
export const MAX_ATTEMPTS = 3;
export const RETRY_LIMIT = 5;

type Scheduler = (work: () => Promise<void>) => void;
let scheduler: Scheduler | undefined;
/** Tests capture the post-response work instead of calling next's after(). */
export function setSchedulerForTests(s: Scheduler | undefined) {
  scheduler = s;
}
export function scheduleAfterResponse(work: () => Promise<void>) {
  (scheduler ?? after)(work);
}

/** Runs after a new memo is saved. Never throws (nobody is waiting for it). */
export async function organizeAfterCreate(id: string, now = new Date()): Promise<void> {
  try {
    await organizeMemo(await getDb(), id, currentOrganizer(), now);
  } catch (e) {
    console.error("organize after create failed", id, (e as Error)?.name ?? e);
  }
}

/**
 * Runs after the list is returned: re-organizes open memos that are stuck `pending` (60s+ old)
 * or `failed` with fewer than 3 attempts — oldest first, at most 5. With no organizer it only
 * marks pending memos `skipped`.
 */
export async function retryStaleOrganize(now = new Date()): Promise<void> {
  try {
    const db = await getDb();
    const organizer = currentOrganizer();
    const stalePending = and(eq(memos.organizeStatus, "pending"), lte(memos.createdAt, new Date(now.getTime() - STALE_PENDING_MS)));
    const retryable = organizer ? or(stalePending, and(eq(memos.organizeStatus, "failed"), lt(memos.organizeAttempts, MAX_ATTEMPTS))) : stalePending;
    const rows = await db
      .select({ id: memos.id })
      .from(memos)
      .where(and(eq(memos.status, "open"), retryable))
      .orderBy(asc(memos.createdAt), asc(memos.id))
      .limit(RETRY_LIMIT);
    for (const { id } of rows) {
      try {
        await organizeMemo(db, id, organizer, now);
      } catch (e) {
        console.error("organize retry failed", id, (e as Error)?.name ?? e);
      }
    }
  } catch (e) {
    console.error("organize retry scan failed", (e as Error)?.name ?? e);
  }
}
