"use client";

import { useEffect, useRef, useState } from "react";
import { copy } from "@/copy/ja";

/** How far the page is down while it refreshes. Dragging it at least this far arms the refresh. */
export const PULL_HOLD = 56;
const PULL_LIMIT = 160; // the page never goes further than this, however long the drag
const PULL_GAIN = 0.6; // how much of the finger's first pixels the page follows
const INTENT_PX = 4; // small on purpose: iOS lets a page keep a touch only if it claims one of the first moves
const KEYBOARD_MIN_PX = 100; // the visual viewport is at least this much shorter than the window: the keyboard is up
const MIN_REFRESH_MS = 600; // a quick answer must not make the loader flash
const FAILED_MS = 1500; // how long the page stays down to show that it failed
const ANNOUNCE_MS = 2000;

/** The page's offset for a drag of `dy` px: it follows the finger, then resists more and more. */
export const pullOffset = (dy: number) => (dy <= 0 ? 0 : PULL_LIMIT * (1 - Math.exp((-dy * PULL_GAIN) / PULL_LIMIT)));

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

type Gesture = { x: number; y: number; pulling: boolean; offset: number };

/** idle; pulling = follows the finger; ready = far enough, release to refresh; then refreshing, and failed if it could not. */
export type PullPhase = "idle" | "pulling" | "ready" | "refreshing" | "failed";

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Pull down from the very top: the whole page (`pageRef`) slides down with the finger and uncovers the loader (`markRef`).
 * Released far enough it stays down while `refresh` runs (it resolves true when the list was read again), then slides back.
 * Sideways drags (row swipes), open sheets/menus/dialogs and typing with the keyboard up are ignored.
 * The offset is written straight to the elements, so a drag does not re-render the list.
 */
export function usePullToRefresh(refresh: () => Promise<boolean>) {
  const [phase, setPhase] = useState<PullPhase>("idle");
  const [announce, setAnnounce] = useState("");
  const pageRef = useRef<HTMLDivElement>(null);
  const markRef = useRef<HTMLDivElement>(null);
  const latest = useRef(refresh);

  useEffect(() => {
    latest.current = refresh;
  });

  useEffect(() => {
    let g: Gesture | null = null;
    let busy = false;
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    /** Puts the page `offset` px down: at once while dragging, sliding there otherwise. */
    const place = (offset: number, slide: boolean) => {
      const page = pageRef.current;
      const mark = markRef.current;
      if (!page || !mark) return;
      page.classList.toggle("pull-slide", slide);
      mark.classList.toggle("pull-slide", slide);
      // No transform at rest: it would make the page the containing block of its fixed and sticky children.
      page.style.transform = offset > 0 ? `translateY(${offset}px)` : "";
      mark.style.transform = `translateY(${offset - PULL_HOLD}px)`;
      mark.style.opacity = String(Math.min(offset / PULL_HOLD, 1));
      mark.style.setProperty("--pull", String(Math.min(offset / PULL_HOLD, 1)));
    };

    const rest = () => {
      place(0, true);
      setPhase("idle");
    };

    const start = (e: TouchEvent) => {
      if (g?.pulling) rest(); // a second finger: give the page back
      g = null;
      if (busy || e.touches.length !== 1 || window.scrollY > 0 || blocked()) return;
      g = { x: e.touches[0].clientX, y: e.touches[0].clientY, pulling: false, offset: 0 };
    };

    const move = (e: TouchEvent) => {
      if (!g) return;
      const dx = e.touches[0].clientX - g.x;
      const dy = e.touches[0].clientY - g.y;
      if (!g.pulling) {
        if (window.scrollY > 0) {
          g = null;
          return;
        }
        if (Math.abs(dx) < INTENT_PX && Math.abs(dy) < INTENT_PX) return;
        if (dy <= 0 || Math.abs(dx) >= dy) {
          g = null; // upward, or sideways (a row swipe): not ours
          return;
        }
        g.pulling = true;
      }
      if (e.cancelable) e.preventDefault(); // the drag moves the page, not the scroll position (also on the way back up)
      g.offset = pullOffset(dy - INTENT_PX);
      place(g.offset, false);
      setPhase(g.offset >= PULL_HOLD ? "ready" : "pulling");
    };

    const run = async () => {
      busy = true;
      clearTimeout(timer);
      setAnnounce("");
      setPhase("refreshing");
      place(PULL_HOLD, true);
      const [ok] = await Promise.all([latest.current().catch(() => false), wait(MIN_REFRESH_MS)]);
      if (gone) return;
      setAnnounce(ok ? copy.pullDone : copy.actionFailed);
      if (!ok) {
        setPhase("failed");
        await wait(FAILED_MS);
        if (gone) return;
      }
      busy = false;
      rest();
      timer = setTimeout(() => setAnnounce(""), ANNOUNCE_MS);
    };

    const end = () => {
      const cur = g;
      g = null;
      if (!cur?.pulling) return;
      if (cur.offset >= PULL_HOLD) void run();
      else rest();
    };

    const cancel = () => {
      if (g?.pulling) rest();
      g = null;
    };

    place(0, false);
    window.addEventListener("touchstart", start, { passive: true });
    window.addEventListener("touchmove", move, { passive: false }); // it calls preventDefault, only while pulling
    window.addEventListener("touchend", end, { passive: true });
    window.addEventListener("touchcancel", cancel, { passive: true });
    return () => {
      gone = true;
      window.removeEventListener("touchstart", start);
      window.removeEventListener("touchmove", move);
      window.removeEventListener("touchend", end);
      window.removeEventListener("touchcancel", cancel);
      clearTimeout(timer);
    };
  }, []);

  return { phase, announce, pageRef, markRef };
}
