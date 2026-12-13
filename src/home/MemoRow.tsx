"use client";

import { useRef, useState } from "react";
import { copy } from "@/copy/ja";
import type { MemoDTO } from "@/memos/repo";

const EDGE_PX = 20;
const COMMIT_PX = 80;
const INTENT_PX = 10;
const CIRCLED = ["①", "②", "③"];

type Props = {
  memo: MemoDTO;
  /** 0-2 for the big "today's three" rows, undefined for the small rows. */
  rank?: number;
  onDone: (memo: MemoDTO) => void;
  /** The circle was tapped: complete now, and keep the row on screen while its check is drawn. */
  onComplete: (memo: MemoDTO) => void;
  /** The check is being drawn (HomeShell keeps the row for a moment after the completion is queued). */
  completing?: boolean;
  onDrop: (memo: MemoDTO) => void;
  /** A tap on the row (not on the circle, not at the end of a swipe). */
  onOpen: (memo: MemoDTO) => void;
  /** Epoch ms of the last list refresh (decides whether a pin still holds). */
  now: number;
};

export function MemoRow({ memo, rank, onDone, onComplete, completing = false, onDrop, onOpen, now }: Props) {
  const [dx, setDx] = useState(0);
  const drag = useRef<{ x: number; y: number; active: boolean; dx: number } | null>(null);
  const swiped = useRef(false); // the touch in progress (or just ended) was a swipe, not a tap

  function onTouchStart(e: React.TouchEvent) {
    swiped.current = false;
    if (completing) {
      drag.current = null; // already completed: nothing to swipe
      return;
    }
    const t = e.touches[0];
    // Leave the screen edges to the OS back gesture.
    if (t.clientX < EDGE_PX || t.clientX > window.innerWidth - EDGE_PX) {
      drag.current = null;
      return;
    }
    drag.current = { x: t.clientX, y: t.clientY, active: false, dx: 0 };
  }

  function onTouchMove(e: React.TouchEvent) {
    const d = drag.current;
    if (!d) return;
    const t = e.touches[0];
    const mx = t.clientX - d.x;
    if (!d.active) {
      if (Math.abs(t.clientY - d.y) > INTENT_PX && Math.abs(t.clientY - d.y) > Math.abs(mx)) {
        drag.current = null; // a vertical scroll
        return;
      }
      if (Math.abs(mx) < INTENT_PX) return;
      d.active = true;
      swiped.current = true;
    }
    d.dx = mx;
    setDx(mx);
  }

  function onTouchEnd() {
    const d = drag.current;
    drag.current = null;
    setDx(0);
    if (!d?.active) return;
    if (d.dx >= COMMIT_PX) onDone(memo);
    else if (d.dx <= -COMMIT_PX) onDrop(memo);
  }

  const big = rank !== undefined;
  const pending = memo.organizeStatus === "pending";
  const reason = memo.priorityReason;
  const pinned = memo.pinnedUntil !== null && Date.parse(memo.pinnedUntil) > now;
  const hint = dx > 0 ? copy.done : dx < 0 ? copy.drop : "";

  return (
    <div className={`row ${big ? "row-big" : "row-small"}`} data-memo-row style={{ touchAction: "pan-y" }}>
      {hint && (
        <span className={`row-hint ${dx > 0 ? "row-hint-done" : "row-hint-drop"}`} aria-hidden="true">
          {hint}
        </span>
      )}
      <div
        className="row-body"
        style={{ transform: dx ? `translateX(${dx}px)` : undefined, transition: dx ? "none" : "transform 0.15s" }}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={() => {
          drag.current = null;
          setDx(0);
        }}
      >
        {big && <span className="row-rank">{CIRCLED[rank]}</span>}
        <button
          type="button"
          className={completing ? "row-circle row-circle-done" : "row-circle"}
          aria-label={copy.done}
          disabled={completing}
          onClick={() => onComplete(memo)}
        >
          {completing && (
            <svg className="row-check" viewBox="0 0 22 22" aria-hidden="true">
              <path d="M6 11.5 L9.8 15 L16 7.5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          )}
        </button>
        <button
          type="button"
          className="row-main"
          onClick={() => {
            if (!swiped.current) onOpen(memo);
          }}
        >
          <span className="row-line">
            <span className={big ? "row-title" : "row-small-title"} data-memo-title>
              {pending ? copy.quoted(memo.rawText) : (memo.title ?? memo.rawText)}
            </span>
            {memo.ambiguousTerms.length > 0 && (
              <span className="row-mark" role="img" aria-label={copy.ambiguous}>
                ?
              </span>
            )}
            {pinned && (
              <svg className="row-pin" role="img" aria-label={copy.pinned} viewBox="0 0 16 16" width="14" height="14">
                <path
                  fill="currentColor"
                  d="M5 1.5h6v1.3l-1 .7v3.2l2 2.3v1H8.8V14L8 15l-.8-1v-3H4v-1l2-2.3V3.5l-1-.7z"
                />
              </svg>
            )}
            {pending && <span className="row-organizing">{copy.organizing}</span>}
          </span>
          {reason && <span className={memo.deadline ? "row-reason row-reason-deadline" : "row-reason"}>{reason}</span>}
        </button>
      </div>
    </div>
  );
}
