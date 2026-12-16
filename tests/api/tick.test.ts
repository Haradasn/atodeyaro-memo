import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, setDbForTests, type Db } from "@/db/client";
import { clarifications, memos, notifications, pushSubscriptions, settings } from "@/db/schema";
import { setPushSenderForTests, type PushMessage } from "@/notify/push";
import { runTick } from "@/notify/tick";
import { GET } from "@/app/api/cron/tick/route";

let db: Db;
let sent: PushMessage[] = [];
let failing = false;
const T = (s: string) => new Date(s);

async function addMemo(o: Partial<typeof memos.$inferInsert> & { rawText: string }) {
  const [m] = await db
    .insert(memos)
    .values({ source: "web", sortKey: 1000, organizeStatus: "done", title: o.rawText, createdAt: T("2026-12-10T00:00:00Z"), ...o })
    .returning();
  return m;
}

beforeEach(async () => {
  db = await createTestDb();
  setDbForTests(db);
  sent = [];
  failing = false;
  setPushSenderForTests(async (_t, payload) => {
    if (failing) throw Object.assign(new Error("x"), { statusCode: 500 });
    sent.push(JSON.parse(payload));
  });
  await db.insert(pushSubscriptions).values({ endpoint: "https://push.example/1", p256dh: "p", auth: "a" });
});
afterEach(() => {
  setPushSenderForTests(undefined);
  setDbForTests(null);
  vi.unstubAllEnvs();
});

test("夜の時刻を0時台と23時台で入れ替えても、その晩の分を飛ばさず、2回も送らない", async () => {
  await addMemo({ rawText: "a" });
  await runTick(db, T("2026-12-14T00:00:00+09:00")); // creates the settings row
  await db.update(settings).set({ nightTime: "00:00" });
  expect((await runTick(db, T("2026-12-15T00:00:00+09:00"))).night).toBe(true); // closes the 14th
  await db.update(settings).set({ nightTime: "23:00" });
  expect((await runTick(db, T("2026-12-15T23:00:00+09:00"))).night).toBe(true); // the 15th has its own
  await db.update(settings).set({ nightTime: "00:00" });
  expect((await runTick(db, T("2026-12-16T00:00:00+09:00"))).night).toBe(false); // the 15th is already closed
  expect((await runTick(db, T("2026-12-17T00:00:00+09:00"))).night).toBe(true);
});

test("CRON_SECRET が無い・違うと動かない", async () => {
  const call = (auth?: string) => GET(new Request("http://localhost/api/cron/tick", { headers: auth ? { authorization: auth } : {} }));
  expect((await call()).status).toBe(503);
  vi.stubEnv("CRON_SECRET", "c".repeat(40));
  expect((await call("Bearer wrong")).status).toBe(401);
  expect((await call(`Bearer ${"c".repeat(40)}`)).status).toBe(200);
});

test("朝7:30に、並べ直した上位3つを1回だけ送る", async () => {
  await addMemo({ rawText: "古いの", sortKey: 1000 });
  await addMemo({ rawText: "締め切り", sortKey: 2000, deadline: T("2026-12-20T14:59:00Z") });
  const now = T("2026-12-14T07:30:00+09:00");
  expect((await runTick(db, now)).morning).toBe(true);
  expect(sent).toHaveLength(1);
  expect(sent[0].title).toContain("今日の3つ");
  expect(sent[0].body).toBe("1. 締め切り\n2. 古いの");
  expect((await runTick(db, T("2026-12-14T07:45:00+09:00"))).morning).toBe(false);
  expect(sent).toHaveLength(1);
});

test("朝の時刻より前と、3時間過ぎたあとは送らない", async () => {
  await addMemo({ rawText: "a" });
  await runTick(db, T("2026-12-14T07:15:00+09:00"));
  await runTick(db, T("2026-12-14T10:45:00+09:00"));
  expect(sent).toHaveLength(0);
});

test("届かなかったら、次の実行で取り戻す", async () => {
  await addMemo({ rawText: "a" });
  failing = true;
  expect((await runTick(db, T("2026-12-14T07:30:00+09:00"))).morning).toBe(false);
  failing = false;
  expect((await runTick(db, T("2026-12-14T07:45:00+09:00"))).morning).toBe(true);
});

test("購読が無ければ何もしない", async () => {
  await db.delete(pushSubscriptions);
  await addMemo({ rawText: "a" });
  await runTick(db, T("2026-12-14T07:30:00+09:00"));
  expect(await db.select().from(notifications)).toHaveLength(0);
});

test("逆算リマインド：前日の昼に1回。完了済みには送らない", async () => {
  const m = await addMemo({ rawText: "電話する", deadline: T("2026-12-18T23:59:00+09:00"), effortMinutes: 15 });
  await addMemo({ rawText: "済んだ", deadline: T("2026-12-18T23:59:00+09:00"), effortMinutes: 15, status: "done" });
  await runTick(db, T("2026-12-17T11:45:00+09:00"));
  expect(sent).toHaveLength(0);
  expect((await runTick(db, T("2026-12-17T12:00:00+09:00"))).reminders).toBe(1);
  expect(sent[0].body).toContain("電話する");
  expect(sent[0].url).toBe(`/?memo=${m.id}`);
  await runTick(db, T("2026-12-17T12:15:00+09:00"));
  expect(sent).toHaveLength(1);
});

test("上限を超える分は翌朝の通知にまとめ、別には送らない", async () => {
  await addMemo({ rawText: "A", deadline: T("2026-12-18T23:59:00+09:00"), effortMinutes: 15 });
  await addMemo({ rawText: "B", deadline: T("2026-12-19T23:59:00+09:00"), effortMinutes: 600 });
  // Both are due at noon on the 17th; cap 3 leaves room for one.
  expect((await runTick(db, T("2026-12-17T12:00:00+09:00"))).reminders).toBe(1);
  expect(sent.map((s) => s.body.split("\n")[0])).toEqual(["A"]);
  await runTick(db, T("2026-12-17T15:00:00+09:00"));
  expect(sent).toHaveLength(1);
  const r = await runTick(db, T("2026-12-18T07:30:00+09:00"));
  expect(r.merged).toBe(1);
  expect(sent[1].body).toContain("そろそろ: B");
  await runTick(db, T("2026-12-18T12:00:00+09:00"));
  expect(sent).toHaveLength(2);
});

test("夜23時に夜の総括。質問の数を本文に入れ、押すと /review", async () => {
  await addMemo({ rawText: "例の資料", clarifyQuestion: "「例の資料」って、どれのこと？", ambiguousTerms: ["例の資料"] });
  const r = await runTick(db, T("2026-12-14T23:00:00+09:00"));
  expect(r.night).toBe(true);
  expect(sent[0].body).toContain("質問1つ");
  expect(sent[0].url).toBe("/review");
  // given-up questions are not counted
  const [m] = await db.select().from(memos);
  await db.insert(clarifications).values({ memoId: m.id, question: "q", status: "given_up", firstAskedOn: "2026-12-10", lastAskedOn: "2026-12-12" });
  await runTick(db, T("2026-12-15T23:00:00+09:00"));
  expect(sent[1].body).not.toContain("質問");
  const rows = await db.select().from(notifications).where(eq(notifications.kind, "night"));
  expect(rows).toHaveLength(2);
});

test("時刻を変えても、その日に送った朝・夜の通知は二度送らない。次の日から新しい時刻で送る", async () => {
  await addMemo({ rawText: "a" });
  await runTick(db, T("2026-12-14T07:30:00+09:00"));
  await runTick(db, T("2026-12-14T23:00:00+09:00"));
  expect(sent).toHaveLength(2);
  // later the same day, both times are moved to a moment that is still in the catch-up window
  await db.update(settings).set({ morningTime: "08:00", nightTime: "23:30" });
  expect((await runTick(db, T("2026-12-14T08:00:00+09:00"))).morning).toBe(false);
  expect((await runTick(db, T("2026-12-14T23:30:00+09:00"))).night).toBe(false);
  expect((await runTick(db, T("2026-12-15T00:15:00+09:00"))).night).toBe(false); // yesterday's night slot, also already sent
  expect(sent).toHaveLength(2);
  expect((await runTick(db, T("2026-12-15T07:30:00+09:00"))).morning).toBe(false); // the old time is no longer a slot
  expect((await runTick(db, T("2026-12-15T08:00:00+09:00"))).morning).toBe(true);
  expect((await runTick(db, T("2026-12-15T23:30:00+09:00"))).night).toBe(true);
  expect(sent).toHaveLength(4);
});
