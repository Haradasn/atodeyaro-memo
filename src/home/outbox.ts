import type { MemoDTO } from "@/memos/repo";

const KEY = "atodeyaro:outbox:v1";

/** `uid` is assigned by `enqueue`: it identifies one queued entry, so two identical actions never get mixed up. */
export type OutboxOp =
  | { kind: "status"; id: string; status: "open" | "done" | "dropped"; closedAt?: string; uid?: string }
  | { kind: "create"; text: string; idempotencyKey: string; uid?: string };

export const PENDING_PREFIX = "pending:";

function defaultStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

// Ops that could not be written to storage stay here so this session still shows and sends them.
const unsaved = new Map<Storage | undefined, OutboxOp[]>();

function write(ops: OutboxOp[], storage: Storage | undefined): boolean {
  try {
    if (!storage) return false;
    storage.setItem(KEY, JSON.stringify(ops));
    return true;
  } catch {
    return false;
  }
}

function stored(storage: Storage | undefined): OutboxOp[] {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(KEY) ?? "[]");
    return Array.isArray(parsed) ? (parsed as OutboxOp[]) : [];
  } catch {
    return [];
  }
}

export function pending(storage: Storage | undefined = defaultStorage()): OutboxOp[] {
  return [...stored(storage), ...(unsaved.get(storage) ?? [])];
}

/** Returns false when the op could not be made durable (it is still kept in memory for this session). */
export function enqueue(op: OutboxOp, storage: Storage | undefined = defaultStorage()): boolean {
  op = { ...op, uid: crypto.randomUUID() };
  if (write([...stored(storage), op], storage)) return true;
  unsaved.set(storage, [...(unsaved.get(storage) ?? []), op]);
  return false;
}

/**
 * Removes one entry: the one with `op.uid`, or (no uid given, e.g. cancelling a create) the first equal one.
 * Returns whether one was removed.
 */
export function removeOp(op: OutboxOp, storage: Storage | undefined = defaultStorage()): boolean {
  const bare = (o: OutboxOp) => JSON.stringify({ ...o, uid: undefined });
  const target = bare(op);
  const find = (ops: OutboxOp[]) =>
    ops.findIndex((o) => (op.uid ? o.uid === op.uid : bare(o) === target));
  const ops = stored(storage);
  const at = find(ops);
  if (at >= 0) {
    ops.splice(at, 1);
    if (write(ops, storage)) return true;
    return false; // cannot happen unless storage broke meanwhile; the op stays stored
  }
  const mem = unsaved.get(storage) ?? [];
  const m = find(mem);
  if (m < 0) return false;
  mem.splice(m, 1);
  unsaved.set(storage, mem);
  return true;
}

/**
 * Sends ops oldest first and stops at the first failure so order is kept.
 * Sent ops are removed from whatever is stored *now* (ops queued or cancelled meanwhile are untouched).
 * Returns how many are left.
 */
export async function flush(
  send: (op: OutboxOp) => Promise<boolean>,
  storage: Storage | undefined = defaultStorage(),
): Promise<number> {
  for (const op of pending(storage)) {
    // Skip entries cancelled or already removed while an earlier one was in flight.
    if (op.uid && !pending(storage).some((p) => p.uid === op.uid)) continue;
    let ok = false;
    try {
      ok = await send(op);
    } catch {
      ok = false;
    }
    if (!ok) break;
    removeOp(op, storage);
  }
  return pending(storage).length;
}

/** Lays the unsent changes over a server list: the last status per memo wins; creates go at the end. */
export function applyPending(list: MemoDTO[], ops: OutboxOp[]): MemoDTO[] {
  const last = new Map<string, string>();
  for (const op of ops) if (op.kind === "status") last.set(op.id, op.status);
  const out = list.filter((m) => (last.get(m.id) ?? "open") === "open");
  let sortKey = out.reduce((max, m) => Math.max(max, m.sortKey), 0);
  for (const op of ops) {
    if (op.kind !== "create") continue;
    sortKey += 1000;
    out.push({
      id: PENDING_PREFIX + op.idempotencyKey,
      rawText: op.text,
      title: null,
      status: "open",
      sortKey,
      place: null,
      createdAt: new Date().toISOString(),
      doneAt: null,
      category: null,
      deadline: null,
      effortMinutes: null,
      pinnedUntil: null,
      priorityReason: null,
      organizeStatus: "pending",
      ambiguousTerms: [],
      clarifyQuestion: null, userEdited: [], reorganizing: false, reorganizeFailed: false, noteCount: 0,
    });
  }
  return out;
}

/** Drops every unsent op, stored and in-memory (used on logout, after the user confirmed). Never throws. */
export function clearOutbox(storage: Storage | undefined = defaultStorage()): void {
  unsaved.delete(storage);
  try {
    storage?.removeItem(KEY);
  } catch {
    // blocked storage: nothing more we can do
  }
}
