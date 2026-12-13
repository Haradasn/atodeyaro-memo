import type { MemoDTO } from "@/memos/repo";
import { isLoggingOut } from "./logoutState";

const KEY = "atodeyaro:list:v1";

function defaultStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/** The last list the server gave us, or null if there is none or it cannot be trusted. */
export function readCachedList(storage: Storage | undefined = defaultStorage()): MemoDTO[] | null {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(KEY) ?? "null");
    return Array.isArray(parsed) ? (parsed as MemoDTO[]) : null;
  } catch {
    return null;
  }
}

export function writeCachedList(list: MemoDTO[], storage: Storage | undefined = defaultStorage()): void {
  if (isLoggingOut()) return;
  try {
    storage?.setItem(KEY, JSON.stringify(list));
  } catch {
    // storage full or blocked: the cache is only a speed-up
  }
}

/** Forgets the device copy of the list (used on logout). Never throws. */
export function clearCachedList(storage: Storage | undefined = defaultStorage()): void {
  try {
    storage?.removeItem(KEY);
  } catch {
    // blocked storage: nothing more we can do
  }
}
