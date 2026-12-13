"use client";

import { useEffect, useRef, useState } from "react";
import { copy } from "@/copy/ja";

export const PULL_THRESHOLD = 64;
const PULL_MAX = 96;
const INTENT_PX = 10;
const KEYBOARD_MIN_PX = 100; // the visual viewport is at least this much shorter than the window: the keyboard is up
const ANNOUNCE_MS = 2000;

/** Anything modal that is open, or a text field being typed in with the keyboard up: the page must not react to a pull. */
const BLOCKING = 'dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [aria-modal="true"]';

function blocked(): boolean {
  if (document.querySelector(BLOCKING)) return true;
  const el = document.activeElement;
  const field = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el instanceof HTMLElement && el.isContentEditable);
  // A field can stay focused after the keyboard is dismissed (it must not leave the pull dead): the keyboard counts as up
  // only while it really covers part of the screen.
  const vv = window.visualViewport;
  return field && vv !== null && vv.height < window.innerHeight - KEYBOARD_MIN_PX;
}

type Gesture = { x: number; y: number; pulling: boolean };

/**
 * Pull down from the very top of the page, release past the threshold, and `refresh` runs (it resolves true when the
 * list was read again). Sideways drags (row swipes), open sheets/menus/dialogs and a focused text field are ignored.
 */
export function usePullToRefresh(refresh: () => Promise<boolean>) {
  const [pull, setPull] = useState(0); // how far the finger has pulled, in px (0 when idle)
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false); // the last pull could not read the list (shown in the same slot for a moment)
  const [announce, setAnnounce] = useState("");
  const latest = useRef(refresh);
  const busy = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    latest.current = refresh;
  });

  useEffect(() => {
    let g: Gesture | null = null;

    const start = (e: TouchEvent) => {
      g = null;
      if (busy.current || e.touches.length !== 1 || window.scrollY > 0 || blocked()) return;
      g = { x: e.touches[0].clientX, y: e.touches[0].clientY, pulling: false };
    };

    const move = (e: TouchEvent) => {
      if (!g) return;
      if (e.touches.length !== 1 || window.scrollY > 0) {
        g = null;
        setPull(0);
        return;
      }
      const dx = e.touches[0].clientX - g.x;
      const dy = e.touches[0].clientY - g.y;
      if (!g.pulling) {
        if (Math.abs(dx) < INTENT_PX && Math.abs(dy) < INTENT_PX) return;
        if (dy <= 0 || Math.abs(dx) >= dy) {
          g = null; // upward, or sideways (a row swipe): not ours
          return;
        }
        g.pulling = true;
      }
      setPull(Math.min(dy, PULL_MAX));
    };

    const end = (e: TouchEvent) => {
      const cur = g;
      g = null;
      if (!cur?.pulling) return;
      setPull(0);
      const dy = e.changedTouches[0].clientY - cur.y;
      if (dy < PULL_THRESHOLD || busy.current) return;
      busy.current = true;
      setRefreshing(true);
      clearTimeout(timer.current);
      setAnnounce("");
      setFailed(false);
      latest
        .current()
        .catch(() => false)
        .then((ok) => {
          busy.current = false;
          setRefreshing(false);
          setFailed(!ok);
          setAnnounce(ok ? copy.pullDone : copy.actionFailed);
          timer.current = setTimeout(() => {
            setAnnounce("");
            setFailed(false);
          }, ANNOUNCE_MS);
        });
    };

    const cancel = () => {
      g = null;
      setPull(0);
    };

    window.addEventListener("touchstart", start, { passive: true });
    window.addEventListener("touchmove", move, { passive: true });
    window.addEventListener("touchend", end, { passive: true });
    window.addEventListener("touchcancel", cancel, { passive: true });
    return () => {
      window.removeEventListener("touchstart", start);
      window.removeEventListener("touchmove", move);
      window.removeEventListener("touchend", end);
      window.removeEventListener("touchcancel", cancel);
      clearTimeout(timer.current);
    };
  }, []);

  return { pull, refreshing, failed, announce };
}
