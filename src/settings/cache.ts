import { isLoggingOut } from "@/home/logoutState";
import type { PasskeyDTO, SettingsDTO } from "./repo";

const KEY = "atodeyaro:settings:v1";

export type SettingsData = { settings: SettingsDTO; shortcutLastAt: string | null; passkeys: PasskeyDTO[] };

function defaultStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

const HM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The last answer the server gave us, or null if there is none or it cannot be trusted. */
export function readSettingsCache(storage: Storage | undefined = defaultStorage()): SettingsData | null {
  try {
    const p = JSON.parse(storage?.getItem(KEY) ?? "null") as Partial<SettingsData> | null;
    const s = p?.settings;
    if (!p || !s || !HM.test(s.morningTime) || !HM.test(s.nightTime) || !Number.isInteger(s.dailyCap)) return null;
    return {
      settings: { morningTime: s.morningTime, nightTime: s.nightTime, dailyCap: s.dailyCap },
      shortcutLastAt: typeof p.shortcutLastAt === "string" ? p.shortcutLastAt : null,
      passkeys: Array.isArray(p.passkeys) ? p.passkeys : [],
    };
  } catch {
    return null;
  }
}

export function writeSettingsCache(data: SettingsData, storage: Storage | undefined = defaultStorage()): void {
  if (isLoggingOut()) return; // a late answer must not put the device copy back after a logout
  try {
    storage?.setItem(KEY, JSON.stringify(data));
  } catch {
    // storage full or blocked: the cache is only a speed-up
  }
}

/** Forgets the device copy (used on logout). Never throws. */
export function clearSettingsCache(storage: Storage | undefined = defaultStorage()): void {
  try {
    storage?.removeItem(KEY);
  } catch {
    // blocked storage: nothing more we can do
  }
}
