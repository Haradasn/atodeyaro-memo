import { and, asc, eq, isNull, lt, lte, or, sql } from "drizzle-orm";
import { after } from "next/server";
import { getDb } from "@/db/client";
import type { Db } from "@/db/client";
import { memos } from "@/db/schema";
import { MAX_ORGANIZE_ATTEMPTS } from "@/ai/limits";
import { currentOrganizer, organizeMemo } from "@/ai/run";

export const STALE_PENDING_MS = 60_000;
export const MAX_ATTEMPTS = MAX_ORGANIZE_ATTEMPTS;
export const RETRY_LIMIT = 5;
export const LEASE_MS = 90_000;

type Scheduler = (work: () => Promise<void>) => void;
let scheduler: Scheduler | undefined;
/** Tests capture the post-response work instead of calling next's after(). */
export function setSchedulerForTests(s: Scheduler | undefined) {
  scheduler = s;
}
export function scheduleAfterResponse(work: () => Promise<void>) {
  (scheduler ?? after)(work);
}

/**
 * Takes the memo's lease atomically and counts the run (attempts + 1) in the same UPDATE, so a run
 * that is killed mid-call still used up an attempt. Returns false when a live run owns the lease
 * or the memo has used all its attempts.
 */
async function claim(db: Db, id: string, now: Date): Promise<boolean> {
  const got = await db
    .update(memos)
    .set({ organizeStartedAt: now, organizeAttempts: sql`${memos.organizeAttempts} + 1` })
    .where(
      and(
        eq(memos.id, id),
        lt(memos.organizeAttempts, MAX_ATTEMPTS),
        or(isNull(memos.organizeStartedAt), lt(memos.organizeStartedAt, new Date(now.getTime() - LEASE_MS))),
      ),
    )
    .returning({ id: memos.id });
  return got.length > 0;
}

/** Claim, organize, release (only our own lease). Skips silently when someone else holds it. */
async function organizeClaimed(db: Db, id: string, organizer: ReturnType<typeof currentOrganizer>, now: Date): Promise<void> {
  if (!(await claim(db, id, now))) return;
  try {
    await organizeMemo(db, id, organizer, now);
  } finally {
    await db
      .update(memos)
      .set({ organizeStartedAt: null })
      .where(and(eq(memos.id, id), eq(memos.organizeStartedAt, now)));
  }
}

/** Runs after a new memo is saved. Never throws (nobody is waiting for it). */
export async function organizeAfterCreate(id: string, now = new Date()): Promise<void> {
  try {
    await organizeClaimed(await getDb(), id, currentOrganizer(), now);
  } catch (e) {
    console.error("organize after create failed", id, (e as Error)?.name ?? e);
  }
}

/**
 * Runs after the list is returned: re-organizes open memos that are stuck `pending` (60s+ old)
 * or `failed`/`skipped` (the latter only once an organizer exists), or waiting on a note / "organize again", with fewer than 3 attempts — oldest first, at most 5. With no organizer it only
 * marks pending memos `skipped`.
 */
export async function retryStaleOrganize(now = new Date()): Promise<void> {
  try {
    const db = await getDb();
    const organizer = currentOrganizer();
    const stalePending = and(eq(memos.organizeStatus, "pending"), lt(memos.organizeAttempts, MAX_ATTEMPTS), lte(memos.createdAt, new Date(now.getTime() - STALE_PENDING_MS)));
    const noLease = or(isNull(memos.organizeStartedAt), lt(memos.organizeStartedAt, new Date(now.getTime() - LEASE_MS)));
    // A note / "organize again" the last run has not covered yet (organize_requested_at newer than organized_at).
    const wantsReorganize = and(
      sql`${memos.organizeRequestedAt} > coalesce(${memos.organizedAt}, 'epoch'::timestamptz)`,
      lt(memos.organizeAttempts, MAX_ATTEMPTS),
    );
    const retryable = organizer
      ? or(stalePending, wantsReorganize, and(or(eq(memos.organizeStatus, "failed"), eq(memos.organizeStatus, "skipped")), lt(memos.organizeAttempts, MAX_ATTEMPTS)))
      : or(stalePending, wantsReorganize); // without an organizer the run only clears "reorganizing"
    const rows = await db
      .select({ id: memos.id })
      .from(memos)
      .where(and(eq(memos.status, "open"), noLease, retryable))
      .orderBy(asc(memos.createdAt), asc(memos.id))
      .limit(RETRY_LIMIT);
    await Promise.allSettled(
      rows.map(({ id }) =>
        organizeClaimed(db, id, organizer, now).catch((e) => console.error("organize retry failed", id, (e as Error)?.name ?? e)),
      ),
    );
  } catch (e) {
    console.error("organize retry scan failed", (e as Error)?.name ?? e);
  }
}
