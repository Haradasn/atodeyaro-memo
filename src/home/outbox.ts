import type { MemoDTO } from "@/memos/repo";

const KEY = "atodeyaro:outbox:v1";

export type OutboxOp =
  | { kind: "status"; id: string; status: "open" | "done" | "dropped" }
  | { kind: "create"; text: string; idempotencyKey: string };

export const PENDING_PREFIX = "pending:";

function defaultStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

function write(ops: OutboxOp[], storage: Storage | undefined) {
  try {
    storage?.setItem(KEY, JSON.stringify(ops));
  } catch {
    // nothing more we can do; the in-memory view still shows the change
  }
}

export function pending(storage: Storage | undefined = defaultStorage()): OutboxOp[] {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(KEY) ?? "[]");
    return Array.isArray(parsed) ? (parsed as OutboxOp[]) : [];
  } catch {
    return [];
  }
}

export function enqueue(op: OutboxOp, storage: Storage | undefined = defaultStorage()): void {
  write([...pending(storage), op], storage);
}

/** Removes the first op equal to `op` (used to cancel a not-yet-sent create). Returns whether one was removed. */
export function removeOp(op: OutboxOp, storage: Storage | undefined = defaultStorage()): boolean {
  const ops = pending(storage);
  const target = JSON.stringify(op);
  const at = ops.findIndex((o) => JSON.stringify(o) === target);
  if (at < 0) return false;
  ops.splice(at, 1);
  write(ops, storage);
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
    });
  }
  return out;
}
