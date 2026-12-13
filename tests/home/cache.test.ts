import { describe, expect, test } from "vitest";
import { clearCachedList, readCachedList, writeCachedList } from "@/home/cache";
import { setLoggingOut } from "@/home/logoutState";
import type { MemoDTO } from "@/memos/repo";

const memo = (id: string): MemoDTO => ({
  id,
  rawText: id,
  title: null,
  status: "open",
  sortKey: 1000,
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

function fakeStorage(data: Record<string, string> = {}): Storage {
  return {
    getItem: (k: string) => data[k] ?? null,
    setItem: (k: string, v: string) => void (data[k] = v),
  } as unknown as Storage;
}

describe("cache", () => {
  test("書いた一覧をそのまま読める", () => {
    const s = fakeStorage();
    writeCachedList([memo("a")], s);
    expect(readCachedList(s)).toEqual([memo("a")]);
  });
  test("何も書いていなければ null", () => {
    expect(readCachedList(fakeStorage())).toBeNull();
  });
  test("壊れたJSONなら readCachedList は null", () => {
    expect(readCachedList(fakeStorage({ "atodeyaro:list:v1": "{oops" }))).toBeNull();
    expect(readCachedList(fakeStorage({ "atodeyaro:list:v1": '{"a":1}' }))).toBeNull();
  });
  test("getItem が例外を投げても null、writeCachedList も投げない", () => {
    const s = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("quota");
      },
    } as unknown as Storage;
    expect(readCachedList(s)).toBeNull();
    expect(() => writeCachedList([memo("a")], s)).not.toThrow();
  });
});

describe("clearCachedList", () => {
  const withRemove = (data: Record<string, string>) =>
    ({
      getItem: (k: string) => data[k] ?? null,
      setItem: (k: string, v: string) => void (data[k] = v),
      removeItem: (k: string) => void delete data[k],
    }) as unknown as Storage;
  test("キャッシュを消す", () => {
    const s = withRemove({});
    writeCachedList([memo("a")], s);
    clearCachedList(s);
    expect(readCachedList(s)).toBeNull();
  });
  test("storage が例外を投げても投げない", () => {
    const boom = () => {
      throw new Error("denied");
    };
    const s = { getItem: boom, setItem: boom, removeItem: boom } as unknown as Storage;
    expect(() => clearCachedList(s)).not.toThrow();
    expect(() => clearCachedList(undefined)).not.toThrow();
  });
});

test("ログアウト中は writeCachedList が何も書かない", () => {
  const s = fakeStorage();
  setLoggingOut(true);
  try {
    writeCachedList([memo("a")], s);
  } finally {
    setLoggingOut(false);
  }
  expect(readCachedList(s)).toBeNull();
});

test("古い版のキャッシュ（新しい項目が無い）でも、足りない項目を既定値で埋めて読める", () => {
  const old = { ...memo("a") } as Partial<MemoDTO>;
  delete old.userEdited;
  delete old.reorganizing;
  delete old.reorganizeFailed;
  delete old.noteCount;
  const storage = fakeStorage({ "atodeyaro:list:v1": JSON.stringify([old]) });
  const [m] = readCachedList(storage)!;
  expect(m.userEdited).toEqual([]);
  expect(m.reorganizing).toBe(false);
  expect(m.reorganizeFailed).toBe(false);
  expect(m.noteCount).toBe(0);
});
