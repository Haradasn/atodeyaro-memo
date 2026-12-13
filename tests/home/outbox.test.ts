import { describe, expect, test } from "vitest";
import { applyPending, clearOutbox, enqueue, flush, pending, removeOp, type OutboxOp } from "@/home/outbox";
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
  category: null,
  deadline: null,
  effortMinutes: null,
  pinnedUntil: null,
  priorityReason: null,
  organizeStatus: "pending",
  ambiguousTerms: [],
  clarifyQuestion: null, userEdited: [], reorganizing: false, reorganizeFailed: false, noteCount: 0,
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
    expect(pending(s)).toMatchObject([done("a"), create("x", "k1")]);
  });

  test("flush は成功した操作だけ取り除き、順序を保つ", async () => {
    const s = fakeStorage();
    const ops = [done("a"), create("x", "k1"), done("b"), done("c")];
    ops.forEach((o) => enqueue(o, s));
    const sent: OutboxOp[] = [];
    // the third op fails: it and everything after it stays, in order
    const left = await flush(async (op) => {
      sent.push(op);
      return JSON.stringify({ ...op, uid: undefined }) !== JSON.stringify(ops[2]);
    }, s);
    expect(left).toBe(2);
    expect(pending(s)).toMatchObject([ops[2], ops[3]]);
    expect(sent).toMatchObject(ops.slice(0, 3));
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
    expect(pending(s)).toMatchObject([done("late")]);
  });

  test("送信中に同じ操作が積まれても、送信済みの分だけが取り除かれる", async () => {
    const s = fakeStorage();
    enqueue(done("A"), s); // in flight below
    const left = await flush(async () => {
      // while that request is in flight the user undoes and does it again: identical to the in-flight op
      enqueue({ kind: "status", id: "A", status: "open" }, s);
      enqueue(done("A"), s);
      return true;
    }, s);
    expect(left).toBe(2);
    expect(pending(s)).toMatchObject([{ kind: "status", id: "A", status: "open" }, done("A")]);
  });

  test("removeOp は uid のある操作を、同じ内容の別の操作と取り違えない", () => {
    const s = fakeStorage();
    enqueue(done("A"), s);
    enqueue(done("A"), s);
    const [first, second] = pending(s);
    expect(removeOp(second, s)).toBe(true);
    expect(removeOp(second, s)).toBe(false); // exactly once
    expect(pending(s)).toEqual([first]);
  });

  test("壊れた保存内容は空の列として扱う", () => {
    const s = fakeStorage();
    s.setItem("atodeyaro:outbox:v1", "{oops");
    expect(pending(s)).toEqual([]);
  });

  test("送信中に後ろの操作が取り消されたら、それは送らない", async () => {
    const s = fakeStorage();
    enqueue(done("a"), s);
    enqueue(create("消される", "kc"), s);
    const sent: OutboxOp[] = [];
    const left = await flush(async (op) => {
      sent.push(op);
      if (op.kind === "status") removeOp(pending(s)[1], s); // user cancels the queued create meanwhile
      return true;
    }, s);
    expect(sent.map((o) => o.kind)).toEqual(["status"]);
    expect(left).toBe(0);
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
    expect(pending(broken)).toMatchObject([done("a")]);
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

describe("clearOutbox", () => {
  const withRemove = () => {
    const data: Record<string, string> = {};
    return {
      getItem: (k: string) => data[k] ?? null,
      setItem: (k: string, v: string) => void (data[k] = v),
      removeItem: (k: string) => void delete data[k],
    } as unknown as Storage;
  };
  test("保存済みの操作を全部消す", () => {
    const s = withRemove();
    enqueue(done("a"), s);
    enqueue(create("x", "k"), s);
    clearOutbox(s);
    expect(pending(s)).toEqual([]);
  });
  test("保存できなかったメモリ上の操作も消す", () => {
    const s = {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {},
    } as unknown as Storage;
    expect(enqueue(done("a"), s)).toBe(false);
    expect(pending(s)).toHaveLength(1);
    clearOutbox(s);
    expect(pending(s)).toEqual([]);
  });
  test("storage が例外を投げても投げない", () => {
    const boom = () => {
      throw new Error("denied");
    };
    const s = { getItem: boom, setItem: boom, removeItem: boom } as unknown as Storage;
    expect(() => clearOutbox(s)).not.toThrow();
    expect(() => clearOutbox(undefined)).not.toThrow();
  });
});

describe("status op with closedAt", () => {
  test("closedAt を持つ status 操作もそのまま積める", async () => {
    const { enqueue, pending } = await import("@/home/outbox");
    const data: Record<string, string> = {};
    const s = { getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => void (data[k] = v) } as unknown as Storage;
    enqueue({ kind: "status", id: "x", status: "done", closedAt: "2026-12-10T03:00:00.000Z" }, s);
    expect(pending(s)[0]).toMatchObject({ status: "done", closedAt: "2026-12-10T03:00:00.000Z" });
  });
});
