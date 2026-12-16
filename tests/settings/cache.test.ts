import { afterEach, describe, expect, test } from "vitest";
import { setLoggingOut } from "@/home/logoutState";
import { clearSettingsCache, readSettingsCache, writeSettingsCache, type SettingsData } from "@/settings/cache";

const data: SettingsData = {
  settings: { morningTime: "07:30", nightTime: "23:00", dailyCap: 3 },
  shortcutLastAt: "2026-12-16T08:02:00.000Z",
  passkeys: [{ id: "a", name: "", createdAt: "2026-12-13T00:00:00.000Z", lastUsedAt: null }],
};

function fakeStorage(store: Record<string, string> = {}): Storage {
  return {
    getItem: (k: string) => store[k] ?? null,
    setItem: (k: string, v: string) => void (store[k] = v),
    removeItem: (k: string) => void delete store[k],
  } as unknown as Storage;
}

afterEach(() => setLoggingOut(false));

describe("設定の端末コピー", () => {
  test("書いたものをそのまま読める。無ければ null", () => {
    const s = fakeStorage();
    expect(readSettingsCache(s)).toBeNull();
    writeSettingsCache(data, s);
    expect(readSettingsCache(s)).toEqual(data);
  });

  test("壊れた中身・形が違う中身は信用しない", () => {
    for (const raw of ["{", "null", "[]", JSON.stringify({ settings: { morningTime: "7:30", nightTime: "23:00", dailyCap: 3 } }), JSON.stringify({ settings: { morningTime: "07:30", nightTime: "23:00", dailyCap: "3" } })]) {
      expect(readSettingsCache(fakeStorage({ "atodeyaro:settings:v1": raw }))).toBeNull();
    }
  });

  test("足りない項目は埋める（ショートカットなし・パスキーなし）", () => {
    const s = fakeStorage({ "atodeyaro:settings:v1": JSON.stringify({ settings: data.settings }) });
    expect(readSettingsCache(s)).toEqual({ settings: data.settings, shortcutLastAt: null, passkeys: [] });
  });

  test("ログアウト中は書かない（遅れて届いた答えで端末のコピーを戻さない）。消すのはいつでもできる", () => {
    const s = fakeStorage();
    setLoggingOut(true);
    writeSettingsCache(data, s);
    expect(readSettingsCache(s)).toBeNull();
    setLoggingOut(false);
    writeSettingsCache(data, s);
    clearSettingsCache(s);
    expect(readSettingsCache(s)).toBeNull();
  });

  test("保存先が使えなくても例外にしない", () => {
    const broken = { getItem: () => { throw new Error("x"); }, setItem: () => { throw new Error("x"); }, removeItem: () => { throw new Error("x"); } } as unknown as Storage;
    expect(readSettingsCache(broken)).toBeNull();
    expect(() => writeSettingsCache(data, broken)).not.toThrow();
    expect(() => clearSettingsCache(broken)).not.toThrow();
  });
});
