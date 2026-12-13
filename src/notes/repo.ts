import { and, asc, eq, isNull, lt, or } from "drizzle-orm";
import type { Db } from "@/db/client";
import { memoNotes, memos } from "@/db/schema";
import { getMemo, requestedAtNotBackwards, type MemoDTO } from "@/memos/repo";

export type NoteDTO = { id: string; text: string; createdAt: string };

export async function listNotes(db: Db, memoId: string): Promise<NoteDTO[]> {
  const rows = await db.select().from(memoNotes).where(eq(memoNotes.memoId, memoId)).orderBy(asc(memoNotes.createdAt), asc(memoNotes.id));
  return rows.map((n) => ({ id: n.id, text: n.text, createdAt: n.createdAt.toISOString() }));
}

export async function memoWithNotes(db: Db, id: string): Promise<{ memo: MemoDTO; notes: NoteDTO[] } | null> {
  const memo = await getMemo(db, id);
  return memo ? { memo, notes: await listNotes(db, id) } : null;
}

/**
 * Adds a note. A repeated idempotencyKey inserts nothing (created: false). Insert and re-arm are separate
 * statements (neon-http has no transactions), so every call - replays included - makes sure the memo is armed
 * for this note: one UPDATE (attempts 0, organize_requested_at = the note's time) that only applies when
 * organize_requested_at is null or older than the note. `armed` says whether it did, so a replay after a failed
 * re-arm repairs it and an ordinary replay changes nothing. null when the memo is missing.
 */
export async function addNote(
  db: Db,
  memoId: string,
  text: string,
  idempotencyKey: string,
  at: Date = new Date(),
): Promise<{ memo: MemoDTO; notes: NoteDTO[]; created: boolean; armed: boolean } | "conflict" | null> {
  const [exists] = await db.select({ id: memos.id }).from(memos).where(eq(memos.id, memoId));
  if (!exists) return null;
  const inserted = await db
    .insert(memoNotes)
    .values({ memoId, text, idempotencyKey, createdAt: at })
    .onConflictDoNothing({ target: memoNotes.idempotencyKey })
    .returning({ id: memoNotes.id });
  const created = inserted.length > 0;
  const [mine] = await db.select({ memoId: memoNotes.memoId, createdAt: memoNotes.createdAt }).from(memoNotes).where(eq(memoNotes.idempotencyKey, idempotencyKey));
  if (mine && mine.memoId !== memoId) return "conflict"; // the key belongs to a note on another memo
  let armed = false;
  if (mine) {
    const rows = await db
      .update(memos)
      .set({ organizeAttempts: 0, organizeRequestedAt: requestedAtNotBackwards(mine.createdAt) })
      .where(and(eq(memos.id, memoId), or(isNull(memos.organizeRequestedAt), lt(memos.organizeRequestedAt, mine.createdAt))))
      .returning({ id: memos.id });
    armed = rows.length > 0;
  }
  const state = await memoWithNotes(db, memoId);
  return state ? { ...state, created, armed } : null;
}
