"use client";

import { useEffect, useRef, useState } from "react";
import { copy } from "@/copy/ja";
import { clearCachedList } from "./cache";
import { clearOutbox, pending } from "./outbox";

/** The 「…」 menu in the home header. Holds 「ログアウト」 for now. */
export function HeaderMenu({ onFailed }: { onFailed: () => void }) {
  const [open, setOpen] = useState(false);
  const [unsent, setUnsent] = useState<number | null>(null); // set while the confirmation is shown
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const firstItem = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open && unsent === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || busy) return;
      setOpen(false);
      setUnsent(null);
      trigger.current?.focus();
    };
    const onPointer = (e: PointerEvent) => {
      if (unsent === null && !root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open, unsent, busy]);

  useEffect(() => {
    if (open) firstItem.current?.focus();
  }, [open]);
  useEffect(() => {
    if (unsent !== null) cancel.current?.focus();
  }, [unsent]);

  async function logout() {
    setBusy(true);
    try {
      const res = await fetch("/api/logout", { method: "POST" });
      if (!res.ok) throw new Error(String(res.status));
    } catch {
      // Do not half log out: keep the device data and the session, just say it failed.
      setBusy(false);
      onFailed();
      return;
    }
    clearCachedList();
    clearOutbox();
    window.location.replace("/login");
  }

  function start() {
    setOpen(false);
    const n = pending().length;
    if (n > 0) setUnsent(n);
    else void logout();
  }

  function confirm() {
    // More may have been queued while the confirmation was open: ask again rather than lose them unseen.
    const n = pending().length;
    if (n !== unsent) setUnsent(n);
    else void logout();
  }

  return (
    <div className="menu" ref={root}>
      <button
        type="button"
        ref={trigger}
        className="menu-btn"
        aria-label={copy.menu}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        …
      </button>
      {open && (
        <div className="menu-pop" role="menu">
          <button type="button" ref={firstItem} role="menuitem" className="menu-item" onClick={start}>
            {copy.logout}
          </button>
        </div>
      )}
      {unsent !== null && (
        <div className="dialog-back">
          <div className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="logout-unsent">
            <p id="logout-unsent" className="dialog-text">
              {copy.logoutUnsent(unsent)}
            </p>
            <div className="dialog-actions">
              <button type="button" ref={cancel} className="dialog-btn" disabled={busy} onClick={() => setUnsent(null)}>
                {copy.logoutCancel}
              </button>
              <button type="button" className="dialog-btn dialog-btn-danger" disabled={busy} onClick={confirm}>
                {copy.logoutConfirm}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
