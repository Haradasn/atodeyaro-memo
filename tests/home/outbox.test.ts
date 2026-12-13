import { describe, expect, test } from "vitest";
import { applyPending, enqueue, flush, pending, removeOp, type OutboxOp } from "@/home/outbox";
import type { MemoDTO } from "@/memos/repo";

const memo = (id: string, sortKey: number): MemoDTO => ({
  id,
  rawText: id,
  title: null,
  status: "open",
  sortKey,
  place: null,
  createdAt: "2026-12-13T00:00:00.000Z",
  doneAt: null,
});

function fakeStorage(): Storage {
  const data: Record<string, string> = {};
  return {
    getItem: (k: string) => data[k] ?? null,
    setItem: (k: string, v: string) => void (data[k] = v),
  } as unknown as Storage;
}

const done = (id: string): OutboxOp => ({ kind: "status", id, status: "done" });
const create = (text: string, key: string): OutboxOp => ({ kind: "create", text, idempotencyKey: key });

describe("outbox", () => {
  test("enqueue した順に pending に並ぶ", () => {
    const s = fakeStorage();
    enqueue(done("a"), s);
    enqueue(create("x", "k1"), s);
    expect(pending(s)).toEqual([done("a"), create("x", "k1")]);
  });

  test("flush は成功した操作だけ取り除き、順序を保つ", async () => {
    const s = fakeStorage();
    const ops = [done("a"), create("x", "k1"), done("b"), done("c")];
    ops.forEach((o) => enqueue(o, s));
    const sent: OutboxOp[] = [];
    // the third op fails: it and everything after it stays, in order
    const left = await flush(async (op) => {
      sent.push(op);
      return JSON.stringify(op) !== JSON.stringify(ops[2]);
    }, s);
    expect(left).toBe(2);
    expect(pending(s)).toEqual([ops[2], ops[3]]);
    expect(sent).toEqual(ops.slice(0, 3));
  });

  test("flush 中に積まれた操作や取り消された操作を巻き込まない", async () => {
    const s = fakeStorage();
    enqueue(create("x", "k1"), s);
    enqueue(done("a"), s);
    const left = await flush(async (op) => {
      if (op.kind === "create") enqueue(done("late"), s);
      if (op.kind === "status") removeOp(create("x", "k1"), s); // already gone: no-op
      return true;
    }, s);
    expect(left).toBe(1);
    expect(pending(s)).toEqual([done("late")]);
  });

  test("壊れた保存内容は空の列として扱う", () => {
    const s = fakeStorage();
    s.setItem("atodeyaro:outbox:v1", "{oops");
    expect(pending(s)).toEqual([]);
  });

  test("applyPending は done の操作を一覧から除き、create を末尾に足す", () => {
    const list = [memo("a", 1000), memo("b", 2000)];
    const out = applyPending(list, [done("a"), create("新しい", "k1")]);
    expect(out.map((m) => m.rawText)).toEqual(["b", "新しい"]);
    expect(out[1].id).toBe("pending:k1");
    expect(out[1].sortKey).toBeGreaterThan(2000);
  });

  test("applyPending は最後の status が open なら残す（元に戻す）", () => {
    const list = [memo("a", 1000)];
    expect(applyPending(list, [done("a"), { kind: "status", id: "a", status: "open" }])).toHaveLength(1);
    expect(applyPending(list, [{ kind: "status", id: "a", status: "dropped" }])).toHaveLength(0);
  });
});

describe("outbox when storage fails", () => {
  const broken = {
    getItem: () => null,
    setItem: () => {
      throw new Error("quota");
    },
  } as unknown as Storage;

  test("enqueue は false を返すが、この回の間は pending に残り、flush で送れる", async () => {
    expect(enqueue(done("a"), broken)).toBe(false);
    expect(pending(broken)).toEqual([done("a")]);
    expect(await flush(async () => true, broken)).toBe(0);
    expect(pending(broken)).toEqual([]);
  });

  test("書けなかった create は removeOp で取り消せる", () => {
    const op = create("x", "k9");
    expect(enqueue(op, broken)).toBe(false);
    expect(removeOp(op, broken)).toBe(true);
    expect(pending(broken)).toEqual([]);
  });
});
