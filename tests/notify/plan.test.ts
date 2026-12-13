import { expect, test } from "vitest";
import { chooseReminders, dueSlot, inferVerdict, isQuiet, nextFactor, nextMorning, remindAt } from "@/notify/plan";
import { addDays, atTokyo, tokyoDay } from "@/notify/time";

const T = (s: string) => new Date(s);

test("tokyoDay は日本時間の日付", () => {
  expect(tokyoDay(T("2026-12-13T14:59:00Z"))).toBe("2026-12-13");
  expect(tokyoDay(T("2026-12-13T15:00:00Z"))).toBe("2026-12-14");
  expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  expect(atTokyo("2026-12-14", "07:30").toISOString()).toBe("2026-12-13T22:30:00.000Z");
});

test("朝の枠：7:30ちょうどから3時間だけ", () => {
  expect(dueSlot(T("2026-12-14T07:29:00+09:00"), "07:30")).toBeNull();
  expect(dueSlot(T("2026-12-14T07:30:00+09:00"), "07:30")?.day).toBe("2026-12-14");
  expect(dueSlot(T("2026-12-14T10:29:00+09:00"), "07:30")?.day).toBe("2026-12-14");
  expect(dueSlot(T("2026-12-14T10:30:00+09:00"), "07:30")).toBeNull();
});

test("夜の枠は日付をまたいでも前日の分", () => {
  expect(dueSlot(T("2026-12-15T00:30:00+09:00"), "23:00")?.day).toBe("2026-12-14");
  expect(dueSlot(T("2026-12-15T02:00:00+09:00"), "23:00")).toBeNull();
});

test("逆算：電話15分は前日の昼、3時間は2日前の昼、作業量なしは前日", () => {
  const fri = T("2026-12-18T23:59:00+09:00");
  expect(remindAt(fri, 15, 1).toISOString()).toBe(T("2026-12-17T12:00:00+09:00").toISOString());
  expect(remindAt(fri, 180, 1).toISOString()).toBe(T("2026-12-16T12:00:00+09:00").toISOString());
  expect(remindAt(fri, null, 1).toISOString()).toBe(T("2026-12-17T12:00:00+09:00").toISOString());
  expect(remindAt(fri, 180, 2).toISOString()).toBe(T("2026-12-14T12:00:00+09:00").toISOString());
});

test("夜23時〜朝7時半は静か", () => {
  expect(isQuiet(T("2026-12-14T23:00:00+09:00"), "07:30", "23:00")).toBe(true);
  expect(isQuiet(T("2026-12-14T03:00:00+09:00"), "07:30", "23:00")).toBe(true);
  expect(isQuiet(T("2026-12-14T07:30:00+09:00"), "07:30", "23:00")).toBe(false);
  expect(isQuiet(T("2026-12-14T12:00:00+09:00"), "07:30", "23:00")).toBe(false);
});

test("次の朝", () => {
  expect(nextMorning(T("2026-12-14T06:00:00+09:00"), "07:30").toISOString()).toBe(T("2026-12-14T07:30:00+09:00").toISOString());
  expect(nextMorning(T("2026-12-14T12:00:00+09:00"), "07:30").toISOString()).toBe(T("2026-12-15T07:30:00+09:00").toISOString());
});

const opts = { now: T("2026-12-14T12:00:00+09:00"), morning: "07:30", night: "23:00", dailyCap: 3, remindersSentToday: 0 };
const r = (id: string, deadline: string, effort: number | null = 15) => ({ memoId: id, deadline: T(deadline), effortMinutes: effort });

test("上限3なら、昼のリマインドは1件まで。締め切りの近い順", () => {
  const { send, wait } = chooseReminders([r("b", "2026-12-17T23:59:00+09:00"), r("a", "2026-12-16T23:59:00+09:00")], opts);
  expect(send.map((x) => x.memoId)).toEqual(["a"]);
  expect(wait.map((x) => x.memoId)).toEqual(["b"]);
});

test("翌朝では間に合わないものは上限を超えても送る", () => {
  const { send } = chooseReminders(
    [r("a", "2026-12-16T23:59:00+09:00"), r("soon", "2026-12-15T08:00:00+09:00", 60)],
    { ...opts, remindersSentToday: 1 },
  );
  expect(send.map((x) => x.memoId)).toEqual(["soon"]);
});

test("静かな時間はすべて朝に回す（間に合わないものを除く）", () => {
  const night = { ...opts, now: T("2026-12-14T23:30:00+09:00") };
  const { send, wait } = chooseReminders([r("a", "2026-12-16T23:59:00+09:00"), r("soon", "2026-12-15T07:45:00+09:00")], night);
  expect(send.map((x) => x.memoId)).toEqual(["soon"]);
  expect(wait.map((x) => x.memoId)).toEqual(["a"]);
});

test("感想の推定", () => {
  const sentAt = T("2026-12-14T12:00:00+09:00");
  const deadline = T("2026-12-16T23:59:00+09:00");
  const now = T("2026-12-17T23:00:00+09:00");
  expect(inferVerdict({ sentAt, deadline }, { status: "done", doneAt: T("2026-12-14T18:00:00+09:00") }, now)).toBe("right");
  expect(inferVerdict({ sentAt, deadline }, { status: "done", doneAt: T("2026-12-16T10:00:00+09:00") }, now)).toBeNull();
  expect(inferVerdict({ sentAt, deadline }, { status: "done", doneAt: T("2026-12-17T10:00:00+09:00") }, now)).toBe("late");
  expect(inferVerdict({ sentAt, deadline }, { status: "open", doneAt: null }, now)).toBe("late");
  expect(inferVerdict({ sentAt, deadline }, { status: "open", doneAt: null }, T("2026-12-15T23:00:00+09:00"))).toBe("wait");
  expect(inferVerdict({ sentAt, deadline }, { status: "dropped", doneAt: null }, now)).toBe("skip");
});

test("係数は早すぎで短く、遅すぎで長く、0.5〜2に収まる", () => {
  expect(nextFactor(1, "early")).toBeCloseTo(0.8);
  expect(nextFactor(1, "late")).toBeCloseTo(1.25);
  expect(nextFactor(0.5, "early")).toBe(0.5);
  expect(nextFactor(2, "late")).toBe(2);
});
