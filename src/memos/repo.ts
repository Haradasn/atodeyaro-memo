import { asc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { reasonFor } from "@/ranking/rank";
import { MAX_ORGANIZE_ATTEMPTS } from "@/ai/limits";
import { events, memoNotes, memos, type EditableField, type EventKind, type Memo, type MemoStatus, type OrganizeStatus } from "@/db/schema";

export type MemoDTO = {
  id: string;
  rawText: string;
  title: string | null;
  status: MemoStatus;
  sortKey: number;
  place: string | null;
  createdAt: string;
  doneAt: string | null;
  category: string | null;
  deadline: string | null;
  effortMinutes: number | null;
  pinnedUntil: string | null;
  priorityReason: string | null;
  organizeStatus: OrganizeStatus;
  ambiguousTerms: string[];
  clarifyQuestion: string | null;
  userEdited: EditableField[];
  /** A note or "organize again" is waiting to be (or being) organized. */
  reorganizing: boolean;
  /** reorganizing and every attempt is used up. */
  reorganizeFailed: boolean;
  noteCount: number;
};

/** Every memo the API returns goes through here: the stored reason was true when organized, so it is recomputed as of `now`. */
function toDTO(m: Memo, now: Date = new Date(), noteCount = 0): MemoDTO {
  const reorganizing = m.organizeRequestedAt !== null && (m.organizedAt === null || m.organizeRequestedAt.getTime() > m.organizedAt.getTime());
  return {
    id: m.id,
    rawText: m.rawText,
    title: m.title,
    status: m.status,
    sortKey: m.sortKey,
    place: m.place,
    createdAt: m.createdAt.toISOString(),
    doneAt: m.doneAt?.toISOString() ?? null,
    category: m.category,
    deadline: m.deadline?.toISOString() ?? null,
    effortMinutes: m.effortMinutes,
    pinnedUntil: m.pinnedUntil?.toISOString() ?? null,
    priorityReason: m.organizeStatus === "pending" ? null : reasonFor(m, now),
    organizeStatus: m.organizeStatus,
    ambiguousTerms: m.ambiguousTerms,
    clarifyQuestion: m.clarifyQuestion,
    userEdited: m.userEdited as EditableField[],
    reorganizing,
    reorganizeFailed: reorganizing && m.organizeAttempts >= MAX_ORGANIZE_ATTEMPTS,
    noteCount,
  };
}

async function countNotes(db: Db, memoId: string): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(memoNotes).where(eq(memoNotes.memoId, memoId));
  return r.n;
}

/** toDTO with the memo's note count looked up. */
async function dto(db: Db, m: Memo, now: Date = new Date()): Promise<MemoDTO> {
  return toDTO(m, now, await countNotes(db, m.id));
}

export async function getMemo(db: Db, id: string): Promise<MemoDTO | null> {
  const [row] = await db.select().from(memos).where(eq(memos.id, id));
  return row ? dto(db, row) : null;
}

/** organize_requested_at never moves backwards (a late or replayed request cannot un-request newer work). */
export const requestedAtNotBackwards = (at: Date) =>
  sql<Date>`greatest(coalesce(${memos.organizeRequestedAt}, 'epoch'::timestamptz), ${at.toISOString()}::timestamptz)`;

/**
 * Marks the memo as needing another organize pass, in ONE UPDATE: attempts back to 0 and
 * organize_requested_at = `now`. organize_status is never touched (a done memo stays done).
 */
export async function requestReorganize(db: Db, id: string, now: Date = new Date()): Promise<void> {
  await db.update(memos).set({ organizeAttempts: 0, organizeRequestedAt: requestedAtNotBackwards(now) }).where(eq(memos.id, id));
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
  return { memo: await dto(db, existing), created: false };
}

export async function listOpenMemos(db: Db): Promise<MemoDTO[]> {
  const rows = await db.select().from(memos).where(eq(memos.status, "open")).orderBy(asc(memos.sortKey), asc(memos.createdAt), asc(memos.id));
  const now = new Date();
  if (rows.length === 0) return [];
  const counts = await db
    .select({ memoId: memoNotes.memoId, n: sql<number>`count(*)::int` })
    .from(memoNotes)
    .where(inArray(memoNotes.memoId, rows.map((m) => m.id)))
    .groupBy(memoNotes.memoId);
  const byMemo = new Map(counts.map((c) => [c.memoId, c.n]));
  return rows.map((m) => toDTO(m, now, byMemo.get(m.id) ?? 0));
}

/**
 * 0-based index of the memo among open memos in list order (sortKey, createdAt, id),
 * or null when the memo isn't open. Counts only rows ordered strictly before it.
 */
async function rankAmongOpen(db: Db, memo: Memo): Promise<number | null> {
  if (memo.status !== "open") return null;
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(memos)
    .where(
      sql`${memos.status} = 'open' and (${memos.sortKey}, ${memos.createdAt}, ${memos.id}) < (${memo.sortKey}, ${memo.createdAt}, ${memo.id})`,
    );
  return r.n;
}

async function recordEvent(db: Db, kind: EventKind, memoId: string, payload: Record<string, unknown>) {
  await db.insert(events).values({ kind, memoId, payload });
}

const statusEvent: Record<MemoStatus, EventKind> = { done: "completed", dropped: "dropped", open: "reopened" };

/**
 * Moves a memo between open / done / dropped. done sets doneAt, dropped sets droppedAt, open clears both
 * (sortKey and any expired pin are left alone). `closedAt` backdates the close time (used by "undo"):
 * only honored for done/dropped and only when it is not in the future; otherwise `now` is used.
 */
export async function setStatus(
  db: Db,
  id: string,
  status: MemoStatus,
  now: Date = new Date(),
  closedAt?: Date,
): Promise<MemoDTO | null> {
  const [before] = await db.select().from(memos).where(eq(memos.id, id));
  if (!before) return null;
  const rankAtEvent = await rankAmongOpen(db, before);
  const at = closedAt && !Number.isNaN(closedAt.getTime()) && closedAt.getTime() <= now.getTime() ? closedAt : now;
  const [row] = await db
    .update(memos)
    .set({ status, doneAt: status === "done" ? at : null, droppedAt: status === "dropped" ? at : null })
    .where(eq(memos.id, id))
    .returning();
  if (!row) return null;
  if (before.status !== status) await recordEvent(db, statusEvent[status], id, { rankAtEvent });
  return dto(db, row, now);
}

export type MemoEdit = {
  title?: string;
  category?: string | null;
  deadline?: string | null;
  effortMinutes?: number | null;
  /** `false` unpins (the only value the API accepts). */
  pinned?: false;
};

/**
 * User edits. Names of the edited fields are added (uniquely) to userEdited in the same UPDATE;
 * a deadline/effortMinutes change also drops the pin.
 */
export async function updateMemo(db: Db, id: string, patch: MemoEdit): Promise<MemoDTO | null> {
  const fields = (["title", "category", "deadline", "effortMinutes"] as const).filter((f) => patch[f] !== undefined);
  const [before] = await db.select().from(memos).where(eq(memos.id, id));
  if (!before) return null;
  if (fields.length === 0 && patch.pinned === undefined) return dto(db, before);
  if (fields.length === 0) {
    // unpin only: not an edit of the memo's content
    const [row] = await db.update(memos).set({ pinnedUntil: null }).where(eq(memos.id, id)).returning();
    return row ? dto(db, row) : null;
  }
  const rankAtEvent = await rankAmongOpen(db, before);
  const set: Partial<typeof memos.$inferInsert> = {
    userEdited: sql<EditableField[]>`(select coalesce(array_agg(distinct f), '{}') from unnest(${memos.userEdited} || ${sql.param(fields)}::text[]) as f)` as unknown as EditableField[],
  };
  if (patch.title !== undefined) set.title = patch.title;
  if (patch.category !== undefined) set.category = patch.category;
  if (patch.deadline !== undefined) set.deadline = patch.deadline === null ? null : new Date(patch.deadline);
  if (patch.effortMinutes !== undefined) set.effortMinutes = patch.effortMinutes;
  if (patch.deadline !== undefined || patch.effortMinutes !== undefined || patch.pinned === false) set.pinnedUntil = null;
  const [row] = await db.update(memos).set(set).where(eq(memos.id, id)).returning();
  if (!row) return null;
  await recordEvent(db, "edited", id, { fields: fields as EditableField[], rankAtEvent });
  return dto(db, row);
}

export async function setPlace(db: Db, id: string, place: string): Promise<MemoDTO | null> {
  const [row] = await db.update(memos).set({ place }).where(eq(memos.id, id)).returning();
  return row ? dto(db, row) : null;
}

/**
 * "AIに任せる": removes the named fields from userEdited (chained array_remove, no array parameter)
 * and asks for another organize pass, in one UPDATE. Returns the memo, or null when it does not exist.
 */
export async function releaseFields(db: Db, id: string, fields: EditableField[], now: Date = new Date()): Promise<MemoDTO | null> {
  const userEdited = fields.reduce<ReturnType<typeof sql>>((acc, f) => sql`array_remove(${acc}, ${f}::text)`, sql`${memos.userEdited}`);
  const [row] = await db
    .update(memos)
    .set({ userEdited: userEdited as unknown as EditableField[], organizeAttempts: 0, organizeRequestedAt: requestedAtNotBackwards(now) })
    .where(eq(memos.id, id))
    .returning();
  return row ? dto(db, row, now) : null;
}
