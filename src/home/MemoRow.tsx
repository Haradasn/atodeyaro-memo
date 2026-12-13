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
  onDrop: (memo: MemoDTO) => void;
};

export function MemoRow({ memo, rank, onDone, onDrop }: Props) {
  const [dx, setDx] = useState(0);
  const drag = useRef<{ x: number; y: number; active: boolean; dx: number } | null>(null);

  function onTouchStart(e: React.TouchEvent) {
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
        <button type="button" className="row-circle" aria-label={copy.done} onClick={() => onDone(memo)} />
        <span className={big ? "row-title" : "row-small-title"} data-memo-title>
          {memo.title ?? memo.rawText}
        </span>
      </div>
    </div>
  );
}
