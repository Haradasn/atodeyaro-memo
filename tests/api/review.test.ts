import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";
import { setSchedulerForTests } from "@/ai/after-save";
import { setCandidaterForTests } from "@/ai/candidates";
import type { Organizer, OrganizerInput } from "@/ai/organize";
import { organizeMemo } from "@/ai/run";
import { createTestDb, setDbForTests, type Db } from "@/db/client";
import { clarifications, events, memos, notifications } from "@/db/schema";
import { signSession, SESSION_COOKIE } from "@/lib/auth";
import { getSettings } from "@/notify/settings";
import { loadReview } from "@/review/repo";
import { POST as ANSWER } from "@/app/api/review/answer/route";
import { POST as FEEDBACK } from "@/app/api/review/feedback/route";
import { GET as REVIEW } from "@/app/api/review/route";

let db: Db;
let scheduled: (() => Promise<void>)[] = [];
const T = (s: string) => new Date(s);
const cookie = () => ({ cookie: `${SESSION_COOKIE}=${signSession(new Date())}` });
const post = (fn: (r: Request) => Promise<Response>, body: unknown, headers: Record<string, string> = cookie()) =>
  fn(new Request("http://localhost/api/review", { method: "POST", headers, body: JSON.stringify(body) }));

async function addMemo(o: Partial<typeof memos.$inferInsert> & { rawText: string }) {
  const [m] = await db
    .insert(memos)
    .values({ source: "web", sortKey: 1000, organizeStatus: "done", title: o.rawText, ...o })
    .returning();
  return m;
}
const ambiguous = (rawText: string, createdAt = T("2026-12-10T00:00:00Z")) =>
  addMemo({ rawText, createdAt, ambiguousTerms: ["例の"], clarifyQuestion: `「${rawText}」って、どれのこと？` });

beforeEach(async () => {
  vi.stubEnv("SESSION_SECRET", "s".repeat(40));
  db = await createTestDb();
  setDbForTests(db);
  scheduled = [];
  setSchedulerForTests((w) => scheduled.push(w));
  setCandidaterForTests(async ({ recentTitles }) => recentTitles.slice(0, 2));
});
afterEach(() => {
  setSchedulerForTests(undefined);
  setCandidaterForTests(undefined);
  setDbForTests(null);
  vi.unstubAllEnvs();
});

test("ログインしていないと 401", async () => {
  expect((await REVIEW(new Request("http://localhost/api/review"))).status).toBe(401);
});

test("質問は古い順に2つまで。回答候補が付く。明日の3つと残りの件数", async () => {
  await ambiguous("例の資料", T("2026-12-09T00:00:00Z"));
  await ambiguous("例の件", T("2026-12-10T00:00:00Z"));
  await ambiguous("例のあれ", T("2026-12-11T00:00:00Z"));
  await addMemo({ rawText: "家の電球", category: "家", sortKey: 5000 });
  const r = await loadReview(db, T("2026-12-14T23:00:00+09:00"), async () => ["候補A", "候補B"]);
  expect(r.questions.map((q) => q.rawText)).toEqual(["例の資料", "例の件"]);
  expect(r.questions[0].candidates).toEqual(["候補A", "候補B"]);
  expect(r.top).toHaveLength(3);
  expect(r.rest).toEqual({ total: 1, byCategory: [{ name: "家", count: 1 }] });
});

test("答えないまま3日聞いたら、4日目は聞かない", async () => {
  const m = await ambiguous("例の資料");
  for (const day of ["14", "15", "16"]) {
    const r = await loadReview(db, T(`2026-12-${day}T23:00:00+09:00`), null);
    expect(r.questions).toHaveLength(1);
  }
  // the same day again does not count twice
  await loadReview(db, T("2026-12-16T23:30:00+09:00"), null);
  expect((await loadReview(db, T("2026-12-17T23:00:00+09:00"), null)).questions).toHaveLength(0);
  const [c] = await db.select().from(clarifications).where(eq(clarifications.memoId, m.id));
  expect(c).toMatchObject({ status: "given_up", askedDays: 3 });
  const [row] = await db.select().from(memos).where(eq(memos.id, m.id));
  expect(row.ambiguousTerms).toEqual(["例の"]); // the 「?」 stays
});

test("回答すると、あいまいさが消え、回答つきで整理し直される", async () => {
  const m = await ambiguous("例の資料まとめる");
  await loadReview(db, new Date(), null);
  const res = await post(ANSWER, { memoId: m.id, answer: "来期の予算案" });
  expect(res.status).toBe(200);
  const [row] = await db.select().from(memos).where(eq(memos.id, m.id));
  expect(row).toMatchObject({ ambiguousTerms: [], clarifyQuestion: null, rawText: "例の資料まとめる" });
  expect(scheduled).toHaveLength(1);

  let seen: OrganizerInput | undefined;
  const organizer: Organizer = async (input) => {
    seen = input;
    return { title: "来期の予算案をまとめる", category: "仕事", deadline: null, effortMinutes: 60, ambiguousTerms: ["例の"], clarifyQuestion: "まだ？" };
  };
  await organizeMemo(db, m.id, organizer, new Date());
  expect(seen?.clarification).toEqual({ question: "「例の資料まとめる」って、どれのこと？", answer: "来期の予算案" });
  const [after] = await db.select().from(memos).where(eq(memos.id, m.id));
  expect(after).toMatchObject({ title: "来期の予算案をまとめる", ambiguousTerms: [], clarifyQuestion: null });
  // answered: never asked again
  expect((await loadReview(db, new Date(), null)).questions).toHaveLength(0);
  expect((await post(ANSWER, { memoId: m.id, answer: "x" })).status).toBe(404);
});

test("回答の検証", async () => {
  expect((await post(ANSWER, { memoId: "nope", answer: "x" })).status).toBe(400);
  expect((await post(ANSWER, { memoId: crypto.randomUUID(), answer: " " })).status).toBe(400);
  expect((await post(ANSWER, { memoId: crypto.randomUUID(), answer: "あ".repeat(1001) })).status).toBe(400);
  expect((await post(ANSWER, { memoId: crypto.randomUUID(), answer: "あ".repeat(1000) })).status).toBe(404); // long enough is fine: only the memo is missing
  expect((await post(ANSWER, { memoId: crypto.randomUUID(), answer: "x" }, {})).status).toBe(401);
});

async function reminder(memoId: string, sentAt: Date, deadline: Date) {
  const [n] = await db
    .insert(notifications)
    .values({ kind: "reminder", memoId, dedupeKey: `reminder:${memoId}:${deadline.toISOString()}`, status: "sent", scheduledFor: sentAt, sentAt, payload: { deadline: deadline.toISOString() } })
    .returning();
  return n;
}

test("リマインドの感想：行動から分かるものは聞かず、分からないものを1つだけ聞く", async () => {
  const deadline = T("2026-12-18T23:59:00+09:00");
  const quick = await addMemo({ rawText: "すぐやった", status: "done", doneAt: T("2026-12-14T13:00:00+09:00") });
  const slow = await addMemo({ rawText: "しばらくしてやった", status: "done", doneAt: T("2026-12-17T10:00:00+09:00") });
  const slow2 = await addMemo({ rawText: "これも", status: "done", doneAt: T("2026-12-17T11:00:00+09:00") });
  await reminder(quick.id, T("2026-12-14T12:00:00+09:00"), deadline);
  const n = await reminder(slow.id, T("2026-12-14T12:00:00+09:00"), deadline);
  await reminder(slow2.id, T("2026-12-14T12:00:01+09:00"), deadline);
  const r = await loadReview(db, T("2026-12-17T23:00:00+09:00"), null);
  expect(r.feedback).toMatchObject({ notificationId: n.id, memoTitle: "しばらくしてやった" });
  const inferred = await db.select().from(events).where(eq(events.kind, "reminder_feedback"));
  expect(inferred.map((e) => e.payload)).toEqual([expect.objectContaining({ verdict: "right", inferred: true })]);

  expect((await post(FEEDBACK, { notificationId: n.id, verdict: "early" })).status).toBe(200);
  expect((await getSettings(db)).reminderFactor).toBeCloseTo(0.8);
  expect((await post(FEEDBACK, { notificationId: n.id, verdict: "early" })).status).toBe(404);
  const again = await loadReview(db, T("2026-12-17T23:10:00+09:00"), null);
  expect(again.feedback?.memoTitle).toBe("これも");
});

test("締め切りを過ぎても開いたままのリマインドは『遅すぎ』と推定し、係数を伸ばす", async () => {
  const m = await addMemo({ rawText: "まだ" });
  await reminder(m.id, T("2026-12-14T12:00:00+09:00"), T("2026-12-15T23:59:00+09:00"));
  await loadReview(db, T("2026-12-16T23:00:00+09:00"), null);
  expect((await getSettings(db)).reminderFactor).toBeCloseTo(1.25);
});
