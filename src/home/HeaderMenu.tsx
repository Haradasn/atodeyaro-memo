"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { copy } from "@/copy/ja";
import { clearHistoryCache } from "@/history/cache";
import { clearCachedList } from "./cache";
import { prefetchRegisterOptions } from "@/passkeys/client";
import { usePasskeySupport } from "@/passkeys/support";
import type { PushState } from "@/notify/client";
import { setLoggingOut } from "./logoutState";
import { clearOutbox, pending, type OutboxOp } from "./outbox";

const LOGOUT_TIMEOUT_MS = 8000;
const opKey = (o: OutboxOp) => o.uid ?? JSON.stringify(o);

type Props = {
  onFailed: () => void;
  onBusy: (busy: boolean) => void;
  onPasskey: () => void;
  /** This device's push state (null until known). */
  push?: PushState | null;
  onNotify?: () => void;
  onTestPush?: () => void;
};

/** The 「…」 menu in the home header: 「夜の総括」, 「終わったもの」, 通知, 「Face IDを登録」, a divider, 「ログアウト」. */
export function HeaderMenu({ onFailed, onBusy, onPasskey, push = null, onNotify, onTestPush }: Props) {
  const passkeys = usePasskeySupport();
  const [open, setOpen] = useState(false);
  const [unsent, setUnsent] = useState<number | null>(null); // set while the confirmation is shown
  const [busy, setBusy] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const firstItem = useRef<HTMLAnchorElement>(null);
  const confirming = unsent !== null;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    if (passkeys) void prefetchRegisterOptions(); // ready before 「Face IDを登録」 is tapped
    firstItem.current?.focus();
    return () => document.removeEventListener("keydown", onKey);
  }, [open, passkeys]);

  // A modal <dialog>: the rest of the page is inert, Escape and focus are handled by the browser.
  useEffect(() => {
    const d = dialog.current;
    if (!confirming || !d) return;
    if (!d.open) d.showModal();
    cancel.current?.focus();
  }, [confirming]);

  function setBusyBoth(v: boolean) {
    setBusy(v);
    onBusy(v);
    setLoggingOut(v);
  }

  const refocus = useRef(false);
  // Focus can only return once the modal dialog is gone (until then the rest of the page is inert).
  useEffect(() => {
    if (!confirming && refocus.current) {
      refocus.current = false;
      trigger.current?.focus();
    }
  }, [confirming]);

  function dismiss() {
    refocus.current = true;
    setUnsent(null);
  }

  async function logout() {
    // Only what the user saw (and, if any, confirmed) may be dropped; anything queued from now on is kept.
    const confirmed = new Set(pending().map(opKey));
    setBusyBoth(true);
    try {
      const res = await fetch("/api/logout", { method: "POST", signal: AbortSignal.timeout(LOGOUT_TIMEOUT_MS) });
      if (!res.ok) throw new Error(String(res.status));
    } catch {
      // Do not half log out: keep the device data and the session, just say it failed.
      setBusyBoth(false);
      setUnsent(null);
      onFailed();
      return;
    }
    clearCachedList();
    clearHistoryCache();
    // Ops queued while the request was in flight were never confirmed: keep them, they send after the next login.
    if (pending().every((o) => confirmed.has(opKey(o)))) clearOutbox();
    window.location.replace("/login");
  }

  function start() {
    setOpen(false);
    const n = pending().length;
    if (n > 0) setUnsent(n);
    else void logout();
  }

  function confirm() {
    // More changes may have been queued while the confirmation was open: ask again rather than lose them unseen.
    const n = pending().length;
    if (unsent !== null && n > unsent) setUnsent(n);
    else void logout();
  }

  return (
    <div className="menu">
      <button
        type="button"
        ref={trigger}
        className="menu-btn"
        aria-label={copy.menu}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={busy}
        onClick={() => setOpen((o) => !o)}
      >
        <svg width="20" height="20" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
          <circle cx="4" cy="10" r="1.8" />
          <circle cx="10" cy="10" r="1.8" />
          <circle cx="16" cy="10" r="1.8" />
        </svg>
      </button>
      {open && (
        <>
          <div className="menu-catcher" onClick={() => setOpen(false)} />
          <div className="menu-pop" role="menu">
            <Link href="/review" ref={firstItem} role="menuitem" className="menu-item">
              {copy.review}
            </Link>
            <Link href="/history" role="menuitem" className="menu-item">
              {copy.history}
            </Link>
            {push && push !== "unsupported" && push !== "unconfigured" && (
              <button
                type="button"
                role="menuitem"
                className="menu-item"
                onClick={() => {
                  setOpen(false);
                  if (push === "on") onTestPush?.();
                  else onNotify?.();
                }}
              >
                {push === "on" ? copy.notifyTest : copy.notifyOn}
              </button>
            )}
            {passkeys && (
              <button
                type="button"
                role="menuitem"
                className="menu-item"
                onClick={() => {
                  setOpen(false);
                  onPasskey();
                }}
              >
                {copy.passkeyRegister}
              </button>
            )}
            <div className="menu-sep" role="separator" />
            <button type="button" role="menuitem" className="menu-item" onClick={start}>
              {copy.logout}
            </button>
          </div>
        </>
      )}
      {busy && !confirming && <div className="menu-catcher menu-busy" aria-hidden="true" />}
      {confirming && (
        <dialog
          ref={dialog}
          className="dialog"
          role="alertdialog"
          aria-labelledby="logout-unsent"
          onCancel={(e) => {
            e.preventDefault();
            if (!busy) dismiss();
          }}
        >
          <p id="logout-unsent" className="dialog-text">
            {copy.logoutUnsent(unsent)}
          </p>
          <div className="dialog-actions">
            <button type="button" ref={cancel} className="dialog-btn" disabled={busy} onClick={dismiss}>
              {copy.logoutCancel}
            </button>
            <button type="button" className="dialog-btn dialog-btn-danger" disabled={busy} onClick={confirm}>
              {copy.logoutConfirm}
            </button>
          </div>
        </dialog>
      )}
    </div>
  );
}
