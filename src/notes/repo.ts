import { asc, eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { memoNotes, memos } from "@/db/schema";
import { getMemo, requestReorganize, type MemoDTO } from "@/memos/repo";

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
 * Adds a note. A repeated idempotencyKey inserts nothing and re-arms nothing (created: false).
 * A new note re-arms the memo (attempts 0, organize_requested_at = `at`) in one UPDATE. null when the memo is missing.
 */
export async function addNote(
  db: Db,
  memoId: string,
  text: string,
  idempotencyKey: string,
  at: Date = new Date(),
): Promise<{ memo: MemoDTO; notes: NoteDTO[]; created: boolean } | null> {
  const [exists] = await db.select({ id: memos.id }).from(memos).where(eq(memos.id, memoId));
  if (!exists) return null;
  const inserted = await db
    .insert(memoNotes)
    .values({ memoId, text, idempotencyKey, createdAt: at })
    .onConflictDoNothing({ target: memoNotes.idempotencyKey })
    .returning({ id: memoNotes.id });
  const created = inserted.length > 0;
  if (created) await requestReorganize(db, memoId, at);
  const state = await memoWithNotes(db, memoId);
  return state ? { ...state, created } : null;
}
