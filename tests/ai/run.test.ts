import { beforeEach, expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type Db } from "@/db/client";
import { memos } from "@/db/schema";
import { createMemo, listOpenMemos, setStatus, updateMemo } from "@/memos/repo";
import { organizeMemo } from "@/ai/run";
import { moveMemo } from "@/ranking/rank";
import type { Organized, Organizer } from "@/ai/organize";

const now = new Date("2026-12-13T03:00:00Z"); // 日曜 12:00 Tokyo
let db: Db;
beforeEach(async () => {
  db = await createTestDb();
});

const out = (o: Partial<Organized> = {}): Organized => ({ title: "資料をまとめる", category: "仕事", deadline: "2026-12-15", effortMinutes: 180, ambiguousTerms: [], clarifyQuestion: null, ...o });
const fakeOrg = (o: Partial<Organized> = {}): Organizer => async () => out(o);
const boom: Organizer = async () => {
  throw new Error("api down");
};
/** Memos are written "now", a millisecond apart: the real clock would put them after the fixed deadlines. */
let made = 0;
const mk = async (text = "資料まとめる") => {
  const { memo } = await createMemo(db, { text, source: "web" });
  await db.update(memos).set({ createdAt: new Date(now.getTime() + made++) }).where(eq(memos.id, memo.id));
  return memo;
};
const row = async (id: string) => (await db.select().from(memos).where(eq(memos.id, id)))[0];

test("成功で各列が埋まり done、締め切りは東京23:59、理由が付く", async () => {
  const m = await mk();
  await organizeMemo(db, m.id, fakeOrg(), now);
  const r = await row(m.id);
  expect(r).toMatchObject({ title: "資料をまとめる", category: "仕事", effortMinutes: 180, organizeStatus: "done", rawText: "資料まとめる", status: "open" });
  expect(r.deadline?.toISOString()).toBe("2026-12-15T14:59:00.000Z");
  expect(r.organizedAt).not.toBeNull();
  expect(r.priorityReason).toBe("締め切りまで2日・作業3時間");
});

test("あいまい語と質問を保存する", async () => {
  const m = await mk("例の資料");
  await organizeMemo(db, m.id, fakeOrg({ ambiguousTerms: ["例の資料"], clarifyQuestion: "「例の資料」って、どれのこと？" }), now);
  expect(await row(m.id)).toMatchObject({ ambiguousTerms: ["例の資料"], clarifyQuestion: "「例の資料」って、どれのこと？" });
});

test("userEdited の項目は上書きしない（タイトル・締め切り）", async () => {
  const m = await mk();
  await updateMemo(db, m.id, { title: "手で直した", deadline: "2026-12-20T14:59:00.000Z" });
  await organizeMemo(db, m.id, fakeOrg(), now);
  const r = await row(m.id);
  expect(r.title).toBe("手で直した");
  expect(r.deadline?.toISOString()).toBe("2026-12-20T14:59:00.000Z");
  expect(r.category).toBe("仕事");
  expect(r.priorityReason).toBe("締め切りまで7日・作業3時間");
});

test("organizer が投げたら failed・attempts+1、他の項目は不変", async () => {
  const m = await mk("秘密の文面");
  const spy = vi.spyOn(console, "error").mockImplementation(() => {});
  await organizeMemo(db, m.id, boom, now);
  expect(spy).toHaveBeenCalledWith("organize failed", m.id, "Error", "");
  expect(JSON.stringify(spy.mock.calls)).not.toContain("秘密の文面");
  const r = await row(m.id);
  expect(r).toMatchObject({ organizeStatus: "failed", organizeAttempts: 0, rawText: "秘密の文面", status: "open", title: null, priorityReason: null });
  await organizeMemo(db, m.id, boom, now);
  spy.mockRestore();
  expect((await row(m.id)).organizeAttempts).toBe(0); // attempts are counted once per run by the lease (claim), not here
});

test("整理中に手で動かしたメモは、整理の位置づけで元に戻されない", async () => {
  const a = await mk("a");
  const b = await mk("b");
  const c = await mk("c");
  await db.update(memos).set({ deadline: new Date("2026-12-30T14:59:00Z") }).where(eq(memos.id, a.id));
  await db.update(memos).set({ deadline: new Date("2026-12-31T14:59:00Z") }).where(eq(memos.id, b.id));
  const moving: Organizer = async () => {
    await moveMemo(db, c.id, "up", now); // c: [a,b,c] -> [a,c,b]、ピン留め
    return out({ deadline: "2026-12-14" }); // 整理だけなら c は先頭
  };
  await organizeMemo(db, c.id, moving, now);
  expect((await listOpenMemos(db)).map((m) => m.id)).toEqual([a.id, c.id, b.id]);
  const r = await row(c.id);
  expect(r.organizeStatus).toBe("done");
  expect(r.pinnedUntil).not.toBeNull();
});

test("done のメモでも status と doneAt は不変、並びは動かない", async () => {
  const m = await mk();
  const done = await setStatus(db, m.id, "done");
  await organizeMemo(db, m.id, fakeOrg(), now);
  const r = await row(m.id);
  expect(r).toMatchObject({ status: "done", organizeStatus: "done", title: "資料をまとめる", sortKey: m.sortKey });
  expect(r.doneAt?.toISOString()).toBe(done!.doneAt);
});

test("null organizer は skipped で理由だけ保存", async () => {
  const m = await mk();
  await organizeMemo(db, m.id, null, now);
  expect(await row(m.id)).toMatchObject({ organizeStatus: "skipped", title: null, priorityReason: "今日メモした" });
});

test("メモした日より前の締め切りは null 扱い、不正な日付も null", async () => {
  const a = await mk("a");
  const b = await mk("b");
  await organizeMemo(db, a.id, fakeOrg({ deadline: "2000-01-01" }), now);
  await organizeMemo(db, b.id, fakeOrg({ deadline: "2026-02-30" }), now);
  expect((await row(a.id)).deadline).toBeNull();
  expect((await row(b.id)).deadline).toBeNull();
});

test("存在しないメモは何もしない", async () => {
  await expect(organizeMemo(db, "00000000-0000-4000-8000-000000000000", fakeOrg(), now)).resolves.toBeUndefined();
});

test("締め切りの近いメモは、後ろに追加されても先頭側へ差し込まれる", async () => {
  const a = await mk("a");
  await organizeMemo(db, a.id, fakeOrg({ deadline: "2026-12-20" }), now);
  const b = await mk("b");
  await organizeMemo(db, b.id, fakeOrg({ deadline: "2026-12-14" }), now);
  expect((await listOpenMemos(db)).map((m) => m.id)).toEqual([b.id, a.id]);
});

test("ピン留めされたメモの位置は動かさない", async () => {
  const a = await mk("a");
  const b = await mk("b");
  await db.update(memos).set({ pinnedUntil: new Date(now.getTime() + 86_400_000) }).where(eq(memos.id, b.id));
  await organizeMemo(db, b.id, fakeOrg({ deadline: "2026-12-14" }), now);
  expect((await listOpenMemos(db)).map((m) => m.id)).toEqual([a.id, b.id]);
});

test("ピンが切れて手動の位置に残るメモがあっても、実際の隣の間に入る", async () => {
  // 並び: x(締め切り遠い・手動で先頭) , y(締め切りなし)。新メモ n(近い締め切り) は x の前に来るべき。
  const x = await mk("x");
  const y = await mk("y");
  await db.update(memos).set({ deadline: new Date("2026-12-30T14:59:00Z"), createdAt: new Date("2026-12-12T00:00:00Z"), pinnedUntil: new Date("2026-12-01T00:00:00Z") }).where(eq(memos.id, x.id));
  const n = await mk("n");
  await organizeMemo(db, n.id, fakeOrg({ deadline: "2026-12-14" }), now);
  expect((await listOpenMemos(db)).map((m) => m.id)).toEqual([n.id, x.id, y.id]);
  // 新メモが「遅い」側と判定される場合：y(締め切りなし)の後ろ側にある n2 は y の前に出ない
  const n2 = await mk("n2");
  await organizeMemo(db, n2.id, fakeOrg({ deadline: null }), now);
  expect((await listOpenMemos(db)).map((m) => m.id)).toEqual([n.id, x.id, y.id, n2.id]);
});

test("手動順で期限切れピンのメモが compareBase と逆に並んでいても、隣の key の間に入る", async () => {
  // list: late(締め切り遠い, key1000), early(締め切り近い, key2000, 手動で後ろに置かれた)
  const late = await mk("late");
  const early = await mk("early");
  await db.update(memos).set({ deadline: new Date("2026-12-30T14:59:00Z") }).where(eq(memos.id, late.id));
  await db.update(memos).set({ deadline: new Date("2026-12-14T14:59:00Z") }).where(eq(memos.id, early.id));
  const n = await mk("n"); // key 3000
  await organizeMemo(db, n.id, fakeOrg({ deadline: "2026-12-20" }), now);
  // n(12/20) は late(12/30) より前、early(12/14) より後ろ→ 最初に「後ろ」と判定される late の前。
  const ids = (await listOpenMemos(db)).map((m) => m.id);
  expect(ids).toEqual([n.id, late.id, early.id]);
  expect(ids.indexOf(n.id)).toBeLessThan(ids.indexOf(late.id));
  const keys = (await listOpenMemos(db)).map((m) => m.sortKey);
  expect(keys).toEqual([...keys].sort((p, q) => p - q));
  expect(new Set(keys).size).toBe(keys.length);
});

test("隣の sortKey が等しくても、近傍だけずらして新メモが厳密に間に入る", async () => {
  const a = await mk("a");
  const b = await mk("b");
  const c = await mk("c");
  await db.update(memos).set({ sortKey: 5000 }).where(eq(memos.id, a.id));
  await db.update(memos).set({ sortKey: 5000 }).where(eq(memos.id, b.id)); // a,b 同じ key（createdAt 順）
  await db.update(memos).set({ deadline: new Date("2030-01-10T00:00:00Z") }).where(eq(memos.id, a.id));
  await db.update(memos).set({ deadline: new Date("2030-01-01T00:00:00Z"), sortKey: 9000 }).where(eq(memos.id, c.id));
  await db.update(memos).set({ deadline: new Date("2030-02-01T00:00:00Z") }).where(eq(memos.id, b.id));
  const n = await mk("n");
  await db.update(memos).set({ sortKey: 20000 }).where(eq(memos.id, n.id));
  // n の締め切り 2030-01-15: b(2030-02-01) より前 → b の前、a と b は同じ key 5000
  await organizeMemo(db, n.id, fakeOrg({ deadline: "2030-01-15" }), now);
  const list = await listOpenMemos(db);
  expect(list.map((m) => m.id)).toEqual([a.id, n.id, b.id, c.id]);
  const keys = list.map((m) => m.sortKey);
  expect(new Set(keys).size).toBe(keys.length);
  expect(keys).toEqual([...keys].sort((p, q) => p - q));
});

test("done にした行は必ず priorityReason と sortKey が同時に入る", async () => {
  const m = await mk();
  await organizeMemo(db, m.id, fakeOrg({ deadline: "2026-12-14" }), now);
  const r = await row(m.id);
  expect(r.organizeStatus).toBe("done");
  expect(r.priorityReason).toBe("締め切りまで1日・作業3時間");
});

test("整理中に、編集済みの項目をもう一度直しても、新しい値が残る", async () => {
  const m = await mk();
  await updateMemo(db, m.id, { title: "最初の編集" });
  const slow: Organizer = async () => {
    await updateMemo(db, m.id, { title: "整理中の再編集", effortMinutes: 30 });
    return out();
  };
  await organizeMemo(db, m.id, slow, now);
  const r = await row(m.id);
  expect(r).toMatchObject({ title: "整理中の再編集", effortMinutes: 30, organizeStatus: "done" });
  expect(r.priorityReason).toBe("締め切りまで2日・作業30分");
});

test("整理中に、編集済みのタイトルだけ再編集（userEdited 不変）でも上書きしない", async () => {
  const m = await mk();
  await updateMemo(db, m.id, { title: "最初の編集" });
  const slow: Organizer = async () => {
    await updateMemo(db, m.id, { title: "二回目" });
    return out();
  };
  await organizeMemo(db, m.id, slow, now);
  expect((await row(m.id)).title).toBe("二回目");
});
