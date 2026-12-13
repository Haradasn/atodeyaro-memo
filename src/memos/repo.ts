import { asc, eq, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { memos, type Memo, type MemoStatus } from "@/db/schema";

export type MemoDTO = {
  id: string;
  rawText: string;
  title: string | null;
  status: MemoStatus;
  sortKey: number;
  place: string | null;
  createdAt: string;
  doneAt: string | null;
};

function toDTO(m: Memo): MemoDTO {
  return {
    id: m.id,
    rawText: m.rawText,
    title: m.title,
    status: m.status,
    sortKey: m.sortKey,
    place: m.place,
    createdAt: m.createdAt.toISOString(),
    doneAt: m.doneAt?.toISOString() ?? null,
  };
}

/**
 * Appends to the end of the list. The sortKey is computed inside the INSERT
 * (same step as keyAfter: current max + 1000, first = 1000) so no read-then-write race.
 * A repeated idempotencyKey inserts nothing and returns the existing row instead.
 */
export async function createMemo(
  db: Db,
  input: { text: string; source: "shortcut" | "web"; idempotencyKey?: string },
): Promise<{ memo: MemoDTO; created: boolean }> {
  const [row] = await db
    .insert(memos)
    .values({
      rawText: input.text,
      source: input.source,
      idempotencyKey: input.idempotencyKey,
      sortKey: sql`(select coalesce(max(${memos.sortKey}), 0) + 1000 from ${memos})`,
    })
    .onConflictDoNothing({ target: memos.idempotencyKey })
    .returning();
  if (row) return { memo: toDTO(row), created: true };

  const [existing] = await db
    .select()
    .from(memos)
    .where(eq(memos.idempotencyKey, input.idempotencyKey ?? ""));
  return { memo: toDTO(existing), created: false };
}

export async function listOpenMemos(db: Db): Promise<MemoDTO[]> {
  const rows = await db.select().from(memos).where(eq(memos.status, "open")).orderBy(asc(memos.sortKey), asc(memos.createdAt), asc(memos.id));
  return rows.map(toDTO);
}

export async function setStatus(db: Db, id: string, status: MemoStatus): Promise<MemoDTO | null> {
  const [row] = await db
    .update(memos)
    .set({ status, doneAt: status === "done" ? sql`now()` : null })
    .where(eq(memos.id, id))
    .returning();
  return row ? toDTO(row) : null;
}

export async function setPlace(db: Db, id: string, place: string): Promise<MemoDTO | null> {
  const [row] = await db.update(memos).set({ place }).where(eq(memos.id, id)).returning();
  return row ? toDTO(row) : null;
}
