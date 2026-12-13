import { describe, expect, test } from "vitest";
import { readCachedList, writeCachedList } from "@/home/cache";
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
