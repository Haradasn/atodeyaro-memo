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
    if (!Array.isArray(parsed)) return null;
    // A list cached by an older version lacks the newer fields: fill them in so the sheet never reads undefined.
    return (parsed as Partial<MemoDTO>[]).map(
      (m) =>
        ({
          ...m,
          userEdited: Array.isArray(m.userEdited) ? m.userEdited : [],
          reorganizing: m.reorganizing ?? false,
          reorganizeFailed: m.reorganizeFailed ?? false,
          noteCount: m.noteCount ?? 0,
          ambiguousTerms: Array.isArray(m.ambiguousTerms) ? m.ambiguousTerms : [],
        }) as MemoDTO,
    );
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

const VIEW_KEY = "atodeyaro:view:v1";
export type View = "priority" | "category";

/** The list view the user chose last; "priority" when unknown or storage is blocked. */
export function readView(storage: Storage | undefined = defaultStorage()): View {
  try {
    return storage?.getItem(VIEW_KEY) === "category" ? "category" : "priority";
  } catch {
    return "priority";
  }
}

export function writeView(view: View, storage: Storage | undefined = defaultStorage()): void {
  try {
    storage?.setItem(VIEW_KEY, view);
  } catch {
    // blocked storage: the choice just is not remembered
  }
}
