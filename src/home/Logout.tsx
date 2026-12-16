"use client";

import { useEffect, useRef, useState } from "react";
import { copy } from "@/copy/ja";
import { clearHistoryCache } from "@/history/cache";
import { clearSettingsCache } from "@/settings/cache";
import { clearCachedList } from "./cache";
import { setLoggingOut } from "./logoutState";
import { clearOutbox, flush, pending, type OutboxOp } from "./outbox";
import { requestOp } from "./sendStatus";

const LOGOUT_TIMEOUT_MS = 8000;
const SEND_FIRST_MS = 4000; // how long logout waits for unsent changes to go out before asking about them
const opKey = (o: OutboxOp) => o.uid ?? JSON.stringify(o);

type Props = {
  onFailed: () => void;
  /** True while the logout request is in flight (the caller may block its own UI as well). */
  onBusy?: (busy: boolean) => void;
  className?: string;
};

/**
 * The logout button with everything that belongs to it: the confirmation when changes have not been sent yet,
 * the request, and erasing this device's copies. While it runs the page is covered so nothing can be tapped.
 */
export function LogoutButton({ onFailed, onBusy, className }: Props) {
  const [unsent, setUnsent] = useState<number | null>(null); // set while the confirmation is shown
  const [busy, setBusy] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const confirming = unsent !== null;

  // A modal <dialog>: the rest of the page is inert, Escape and focus are handled by the browser.
  useEffect(() => {
    const d = dialog.current;
    if (!confirming || !d) return;
    if (!d.open) d.showModal();
    cancel.current?.focus();
  }, [confirming]);

  function setBusyBoth(v: boolean) {
    setBusy(v);
    onBusy?.(v);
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
    clearSettingsCache();
    // Ops queued while the request was in flight were never confirmed: keep them, they send after the next login.
    if (pending().every((o) => confirmed.has(opKey(o)))) clearOutbox();
    window.location.replace("/login");
  }

  /** The home screen resends when it is open; here nothing does, so try once before saying changes would be lost. */
  async function sendFirst() {
    if (pending().length === 0 || !navigator.onLine) return;
    setBusy(true);
    await Promise.race([flush(async (op) => (await requestOp(op)).ok), new Promise((r) => setTimeout(r, SEND_FIRST_MS))]);
    setBusy(false);
  }

  async function start() {
    await sendFirst();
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
    <>
      <button type="button" ref={trigger} className={className} disabled={busy} onClick={() => void start()}>
        {copy.logout}
      </button>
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
    </>
  );
}
