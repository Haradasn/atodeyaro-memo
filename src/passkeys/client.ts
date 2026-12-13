"use client";

import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";

export type PasskeyResult = "ok" | "cancelled" | "failed" | "retry";

// Safari only lets a ceremony start close to the tap (user activation). So the library and the server's
// options are fetched ahead of time, and the tap goes straight to the browser with nothing awaited first.
type Lib = typeof import("@simplewebauthn/browser");
let loaded: Lib | null = null;
let loading: Promise<Lib> | null = null;
function lib(): Promise<Lib> {
  return (loading ??= import("@simplewebauthn/browser").then((m) => (loaded = m)));
}
/** Loads the library on demand, so the home bundle does not carry it until a passkey is in play. */
export function preloadPasskeyLib(): void {
  void lib().catch(() => {
    loading = null;
  });
}

/** The challenge cookie lives 5 minutes; options older than this are fetched again. */
const OPTIONS_MAX_AGE_MS = 4 * 60_000;
/** A NotAllowedError this soon after a tap is more likely a lost activation than the person cancelling. */
const QUICK_MS = 1000;

type Cached<T> = { json: T; at: number } | null;
let loginOpts: Cached<PublicKeyCredentialRequestOptionsJSON> = null;
let registerOpts: Cached<PublicKeyCredentialCreationOptionsJSON> = null;
const fresh = (c: Cached<unknown>) => c !== null && Date.now() - c.at < OPTIONS_MAX_AGE_MS;

/** True for client-side only: the browser has WebAuthn at all. */
export const passkeysAvailable = (): boolean => typeof window !== "undefined" && typeof window.PublicKeyCredential !== "undefined";

const postJson = (url: string, body?: unknown) =>
  fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

async function fetchOptions<T>(url: string): Promise<Cached<T>> {
  try {
    const res = await postJson(url);
    return res.ok ? { json: (await res.json()) as T, at: Date.now() } : null;
  } catch {
    return null;
  }
}

/** Fetches (or refreshes when stale) the sign-in options. Returns true if they were replaced. */
export async function prefetchLoginOptions(): Promise<boolean> {
  if (fresh(loginOpts)) return false;
  loginOpts = await fetchOptions("/api/passkeys/login/options");
  return loginOpts !== null;
}
export const loginOptionsStale = (): boolean => !fresh(loginOpts);

export async function prefetchRegisterOptions(): Promise<void> {
  if (!fresh(registerOpts)) registerOpts = await fetchOptions("/api/passkeys/register/options");
}

function isNotAllowed(e: unknown): boolean {
  const name = e instanceof Error ? (e.cause instanceof Error ? e.cause.name : e.name) : "";
  return name === "NotAllowedError";
}

/** Dismissing the prompt or being superseded by another ceremony is not a failure. */
function isCancel(e: unknown, l: Lib): boolean {
  if (e instanceof l.WebAuthnError && e.code === "ERROR_CEREMONY_ABORTED") return true;
  const name = e instanceof Error ? (e.cause instanceof Error ? e.cause.name : e.name) : "";
  return name === "NotAllowedError" || name === "AbortError";
}

/**
 * Passkey sign-in; `autofill` runs it as the browser's conditional UI on the password field.
 * That background ceremony is silent unless the person actually picked a passkey and the server refused it
 * (an error before that point must not overwrite what they are doing, e.g. a wrong-password message).
 * The autofill ceremony and the button share one set of options (one challenge cookie).
 */
export async function loginWithPasskey(autofill: boolean): Promise<PasskeyResult> {
  const tapped = Date.now();
  const quiet: PasskeyResult = autofill ? "cancelled" : "failed";
  // Normally both are ready and nothing below is awaited before startAuthentication.
  if (!fresh(loginOpts) && !(await prefetchLoginOptions())) return quiet;
  const l = loaded ?? (await lib());
  const optionsJSON = loginOpts!.json;
  let response;
  try {
    response = await l.startAuthentication({ optionsJSON, useBrowserAutofill: autofill });
  } catch (e) {
    if (!autofill && isNotAllowed(e) && Date.now() - tapped < QUICK_MS) return "retry";
    return isCancel(e, l) ? "cancelled" : quiet;
  }
  loginOpts = null; // the server clears the challenge cookie on any verify answer
  try {
    return (await postJson("/api/passkeys/login/verify", response)).ok ? "ok" : "failed";
  } catch {
    return "failed";
  }
}

/** Ends a pending (autofill) ceremony, e.g. when its field goes away. */
export const cancelPasskeyPrompt = () => loaded?.WebAuthnAbortService.cancelCeremony();

export async function registerPasskey(): Promise<PasskeyResult> {
  const tapped = Date.now();
  if (!fresh(registerOpts)) {
    await prefetchRegisterOptions();
    if (!registerOpts) return "failed";
  }
  const l = loaded ?? (await lib());
  const optionsJSON = registerOpts!.json;
  let response;
  try {
    response = await l.startRegistration({ optionsJSON });
  } catch (e) {
    if (e instanceof l.WebAuthnError && e.code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED") return "ok"; // already on this device
    if (isNotAllowed(e) && Date.now() - tapped < QUICK_MS) return "retry";
    return isCancel(e, l) ? "cancelled" : "failed";
  }
  registerOpts = null;
  try {
    return (await postJson("/api/passkeys/register/verify", response)).ok ? "ok" : "failed";
  } catch {
    return "failed";
  }
}
