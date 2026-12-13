"use client";

// Loaded on demand so the home screen's bundle does not carry it until a passkey is actually used.
type Lib = typeof import("@simplewebauthn/browser");
let loaded: Lib | null = null;
async function lib(): Promise<Lib> {
  return (loaded ??= await import("@simplewebauthn/browser"));
}

export type PasskeyResult = "ok" | "cancelled" | "failed";

/** The browser has WebAuthn at all (judged on the client only). */
export const passkeysAvailable = (): boolean => typeof window !== "undefined" && typeof window.PublicKeyCredential !== "undefined";

/** Dismissing the prompt (NotAllowedError) or being superseded by another ceremony is not a failure. */
function isCancel(e: unknown, l: Lib): boolean {
  if (e instanceof l.WebAuthnError && e.code === "ERROR_CEREMONY_ABORTED") return true;
  const name = e instanceof Error ? (e.cause instanceof Error ? e.cause.name : e.name) : "";
  return name === "NotAllowedError" || name === "AbortError";
}

const postJson = (url: string, body?: unknown) =>
  fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

/**
 * Passkey sign-in; `autofill` runs it as the browser's conditional UI on the password field.
 * That background ceremony is silent unless the person actually picked a passkey and the server refused it
 * (an error before that point must not overwrite what they are doing, e.g. a wrong-password message).
 */
export async function loginWithPasskey(autofill: boolean): Promise<PasskeyResult> {
  const l = await lib();
  const quiet: PasskeyResult = autofill ? "cancelled" : "failed";
  let response;
  try {
    const opts = await postJson("/api/passkeys/login/options");
    if (!opts.ok) return quiet;
    response = await l.startAuthentication({ optionsJSON: await opts.json(), useBrowserAutofill: autofill });
  } catch (e) {
    return isCancel(e, l) ? "cancelled" : quiet;
  }
  try {
    return (await postJson("/api/passkeys/login/verify", response)).ok ? "ok" : "failed";
  } catch {
    return "failed";
  }
}

/** Ends a pending (autofill) ceremony, e.g. when its field goes away. */
export const cancelPasskeyPrompt = () => loaded?.WebAuthnAbortService.cancelCeremony();

export async function registerPasskey(): Promise<PasskeyResult> {
  const l = await lib();
  try {
    const opts = await postJson("/api/passkeys/register/options");
    if (!opts.ok) return "failed";
    const response = await l.startRegistration({ optionsJSON: await opts.json() });
    return (await postJson("/api/passkeys/register/verify", response)).ok ? "ok" : "failed";
  } catch (e) {
    if (e instanceof l.WebAuthnError && e.code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED") return "ok"; // already on this device
    return isCancel(e, l) ? "cancelled" : "failed";
  }
}
