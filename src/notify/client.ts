"use client";

/**
 * Push on this device.
 * - unsupported: no Web Push here
 * - install: iPhone/iPad Safari outside the home-screen app (push only works in the installed app)
 * - unconfigured: the server has no push keys
 * - denied: the user turned notifications off for the app (only the Settings app can undo it)
 * - off / on: whether this device has a subscription
 * - unknown: the server could not be asked (offline, an error), and the device alone cannot tell
 */
export type PushState = "unsupported" | "install" | "unconfigured" | "denied" | "off" | "on" | "unknown";

let publicKey: string | null = null;

function isAppleMobile(): boolean {
  return /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

function standalone(): boolean {
  return window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
}

/** Only a 503 means the server has no keys; anything else that fails is "could not ask". */
async function fetchKey(): Promise<{ key: string } | "unconfigured" | "unknown"> {
  if (publicKey) return { key: publicKey };
  try {
    const res = await fetch("/api/push/key");
    if (res.status === 503) return "unconfigured";
    if (!res.ok) return "unknown";
    publicKey = ((await res.json()) as { publicKey: string }).publicKey;
    return { key: publicKey };
  } catch {
    return "unknown";
  }
}

async function currentSubscription(): Promise<PushSubscription | null> {
  const reg = await navigator.serviceWorker.getRegistration("/");
  return (await reg?.pushManager.getSubscription()) ?? null;
}

async function saveOnServer(sub: PushSubscription): Promise<boolean> {
  try {
    const res = await fetch("/api/push/subscriptions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(sub.toJSON()),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function pushState(): Promise<PushState> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    return isAppleMobile() && !standalone() ? "install" : "unsupported";
  }
  if (Notification.permission === "denied") return "denied";
  const key = await fetchKey();
  if (key === "unconfigured") return "unconfigured";
  const sub = Notification.permission === "granted" ? await currentSubscription() : null;
  if (key === "unknown") return sub ? "on" : "unknown";
  if (sub) void saveOnServer(sub); // the server may have dropped it after failures: register it again quietly
  return sub ? "on" : "off";
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const b64 = (base64url + "=".repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** Must run from a tap: iOS only shows the permission prompt for a user gesture (so it is asked first). */
export async function enablePush(): Promise<"on" | "denied" | "failed"> {
  try {
    const permission = await Notification.requestPermission();
    if (permission !== "granted") return permission === "denied" ? "denied" : "failed";
    const key = await fetchKey();
    if (typeof key === "string") return "failed";
    await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    const reg = await navigator.serviceWorker.ready;
    const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key.key) }));
    return (await saveOnServer(sub)) ? "on" : "failed";
  } catch {
    return "failed";
  }
}

/** When a notification last reached this device: null = none yet (or not registered), undefined = could not be read. */
export async function pushLastSuccess(): Promise<string | null | undefined> {
  try {
    const sub = await currentSubscription();
    if (!sub) return null;
    const res = await fetch("/api/push/status", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ endpoint: sub.endpoint }),
    });
    if (!res.ok) return undefined;
    return ((await res.json()) as { lastSuccessAt: string | null }).lastSuccessAt;
  } catch {
    return undefined;
  }
}

/** How many devices accepted the test notification, or null when it could not be sent. */
export async function sendTestPush(): Promise<number | null> {
  try {
    const res = await fetch("/api/push/test", { method: "POST" });
    if (!res.ok) return null;
    return ((await res.json()) as { delivered: number }).delivered;
  } catch {
    return null;
  }
}

export const NOTIFY_LATER = "atodeyaro:notify-later:v1"; // localStorage: 「あとで」 on the home card
