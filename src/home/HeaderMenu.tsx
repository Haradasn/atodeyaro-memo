"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { copy } from "@/copy/ja";

/** The 「…」 menu in the home header: 「夜の総括」, 「終わったもの」, a divider, 「設定」. */
export function HeaderMenu() {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const firstItem = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    firstItem.current?.focus();
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <div className="menu">
      <button
        type="button"
        ref={trigger}
        className="menu-btn"
        aria-label={copy.menu}
        aria-haspopup="menu"
        aria-expanded={open}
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
            <div className="menu-sep" role="separator" />
            <Link href="/settings" role="menuitem" className="menu-item">
              {copy.settings}
            </Link>
          </div>
        </>
      )}
    </div>
  );
}
