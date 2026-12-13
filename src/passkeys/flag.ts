"use client";

/** localStorage: this device has (or had) a passkey that worked, so the sign-in screen leads with it. */
export const PASSKEY_FLAG = "atodeyaro:passkey:v1";

const listeners = new Set<() => void>();

export function subscribePasskeyFlag(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function readPasskeyFlag(): boolean {
  try {
    return localStorage.getItem(PASSKEY_FLAG) === "1";
  } catch {
    return false;
  }
}

export function writePasskeyFlag(on: boolean): void {
  try {
    if (on) localStorage.setItem(PASSKEY_FLAG, "1");
    else localStorage.removeItem(PASSKEY_FLAG);
  } catch {
    /* storage unavailable: the screen just keeps leading with the password */
  }
  listeners.forEach((l) => l());
}
