"use client";

import { useEffect, useRef, useState } from "react";
import { categoryOrder, copy, effortChoices } from "@/copy/ja";
import type { MemoDTO } from "@/memos/repo";

const CLOSE_DRAG_PX = 100;
const TITLE_MAX = 200;

/** 「12/13(土) 9:12」 in Asia/Tokyo. */
function formatMemoTime(iso: string): string {
  const parts = new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    month: "numeric",
    day: "numeric",
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("month")}/${get("day")}(${get("weekday")}) ${get("hour")}:${get("minute")}`;
}

/** The Tokyo calendar date (YYYY-MM-DD) of an instant, for the date input. */
const tokyoDate = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo" }).format(new Date(iso));

type Props = {
  memo: MemoDTO;
  canUp: boolean;
  canDown: boolean;
  /** Epoch ms of the last list refresh (decides whether a pin still holds). */
  now: number;
  /** The dialog has closed (Escape, backdrop, swipe or a button). */
  onClose: () => void;
  onLeave: (memo: MemoDTO, status: "done" | "dropped") => void;
  /** The server accepted an edit or move: here is the memo as it is now. */
  onUpdated: (memo: MemoDTO) => void;
  onUnauthorized: () => void;
  /** A request failed after the sheet was already gone (the page shows the notice). */
  onFailed: () => void;
};

const NOTE_MS = 4000;
const REQUEST_TIMEOUT_MS = 8000;

export function MemoSheet({ memo, canUp, canDown, now, onClose, onLeave, onUpdated, onUnauthorized, onFailed }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState<string | null>(null); // the title while it is being edited
  const [note, setNote] = useState<string | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve()); // requests go out one at a time, in the order they were made
  const mounted = useRef(true);
  const gone = useRef({ failed: false, unauthorized: false }); // what was already reported after the sheet closed
  const noteTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [dy, setDy] = useState(0);
  const drag = useRef<{ y: number; dy: number } | null>(null);

  useEffect(() => {
    mounted.current = true;
    const d = dialog.current;
    if (d && !d.open) d.showModal();
    return () => {
      mounted.current = false;
      clearTimeout(noteTimer.current);
    };
  }, []);

  const close = () => dialog.current?.close();

  /** Edits and moves are online-only: on any failure nothing changes and the sheet says so. */
  async function sendNow(path: string, init: { method: string; body: object }): Promise<boolean> {
    try {
      const res = await fetch(`/api/memos/${memo.id}${path}`, {
        method: init.method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(init.body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), // a hung request must not stall the queue
      });
      if (res.status === 401) {
        if (mounted.current || !gone.current.unauthorized) onUnauthorized();
        if (!mounted.current) gone.current.unauthorized = true;
        return false;
      }
      if (!res.ok) throw new Error(String(res.status));
      onUpdated(((await res.json()) as { memo: MemoDTO }).memo);
      if (mounted.current) setNote(null);
      return true;
    } catch {
      if (mounted.current) {
        setNote(copy.editFailed);
        clearTimeout(noteTimer.current);
        noteTimer.current = setTimeout(() => setNote(null), NOTE_MS);
      } else if (!gone.current.failed) {
        gone.current.failed = true; // one toast per burst
        onFailed(); // dismissed while the request was out: say so on the page
      }
      return false;
    }
  }

  /** Requests are serialized: each waits for the one before it, so results apply in the order they were asked. */
  function send(path: string, init: { method: string; body: object }): Promise<boolean> {
    const run = queue.current.then(() => sendNow(path, init));
    queue.current = run;
    return run;
  }

  const patch = (body: object) => send("", { method: "PATCH", body });
  const move = (dir: "up" | "down") => send("/move", { method: "POST", body: { dir } });

  const title = memo.title ?? memo.rawText;

  async function commitTitle() {
    if (draft === null) return;
    const next = draft.trim();
    if (next && next !== title && next.length <= TITLE_MAX) await patch({ title: next });
    // keep anything typed while the request was out
    setDraft((cur) => (cur === draft ? null : cur));
  }

  const pinned = memo.pinnedUntil !== null && Date.parse(memo.pinnedUntil) > now;
  const category = categoryOrder.find((c) => c === memo.category) ?? copy.fallbackCategory;

  function onGripDown(e: React.PointerEvent) {
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { y: e.clientY, dy: 0 };
  }
  function onGripMove(e: React.PointerEvent) {
    const d = drag.current;
    if (!d) return;
    d.dy = Math.max(0, e.clientY - d.y);
    setDy(d.dy);
  }
  function onGripUp() {
    const d = drag.current;
    drag.current = null;
    setDy(0);
    if (d && d.dy >= CLOSE_DRAG_PX) close();
  }

  return (
    <dialog
      ref={dialog}
      className="sheet-dialog"
      aria-label={copy.sheetLabel}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) close(); // the area around the sheet is the backdrop
      }}
    >
      <div
        className="sheet"
        style={{ transform: dy ? `translateY(${dy}px)` : undefined, transition: dy ? "none" : undefined }}
      >
        <div
          className="sheet-grab"
          onPointerDown={onGripDown}
          onPointerMove={onGripMove}
          onPointerUp={onGripUp}
          onPointerCancel={onGripUp}
        >
          <span className="sheet-grip" aria-hidden="true" />
        </div>

        <div className="sheet-body">
          <input
            className="sheet-title"
            aria-label={copy.sheetTitle}
            value={draft ?? title}
            maxLength={TITLE_MAX}
            enterKeyHint="done"
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => void commitTitle()}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return; // an IME confirmation, not a save
              if (e.key === "Enter") e.currentTarget.blur();
              else if (e.key === "Escape" && draft !== null) {
                e.preventDefault(); // cancels the edit, not the sheet
                setDraft(null);
              }
            }}
          />

          <blockquote className="sheet-quote" aria-label={copy.sheetOriginal}>
            {memo.rawText}
          </blockquote>

          <p className="sheet-clues meta">
            <span>{formatMemoTime(memo.createdAt)}</span>
            {memo.place && <span>{`${copy.sheetPlace}: ${memo.place}`}</span>}
          </p>

          <section className="sheet-section" aria-label={copy.sheetReason}>
            <h2 className="sheet-h">{copy.sheetReason}</h2>
            {memo.priorityReason && <p className="sheet-reason">{memo.priorityReason}</p>}
            <div className="sheet-moves">
              <button type="button" className="sheet-btn" disabled={!canUp} onClick={() => void move("up")}>
                {copy.moveUp}
              </button>
              <button type="button" className="sheet-btn" disabled={!canDown} onClick={() => void move("down")}>
                {copy.moveDown}
              </button>
            </div>
          </section>

          {memo.ambiguousTerms.length > 0 && memo.clarifyQuestion && (
            <p className="sheet-clarify">{memo.clarifyQuestion}</p>
          )}

          <div className="sheet-chips">
            <div className="sheet-chiprow">
              <label className="sheet-date">
                <span>{copy.deadline}</span>
                <input
                  type="date"
                  value={memo.deadline ? tokyoDate(memo.deadline) : ""}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v) void patch({ deadline: `${v}T23:59:00+09:00` });
                    else if (memo.deadline) void patch({ deadline: null });
                  }}
                />
              </label>
              {memo.deadline && (
                <button type="button" className="sheet-btn" onClick={() => void patch({ deadline: null })}>
                  {copy.clearDeadline}
                </button>
              )}
            </div>

            <div className="sheet-chiprow" role="group" aria-label={copy.effort}>
              {effortChoices.map(([label, minutes]) => (
                <button
                  key={minutes}
                  type="button"
                  className="sheet-chip"
                  aria-pressed={memo.effortMinutes === minutes}
                  onClick={() => void patch({ effortMinutes: memo.effortMinutes === minutes ? null : minutes })}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="sheet-chiprow" role="group" aria-label={copy.category}>
              {categoryOrder.map((name) => (
                <button
                  key={name}
                  type="button"
                  className="sheet-chip"
                  aria-pressed={category === name}
                  onClick={() => {
                    if (category !== name) void patch({ category: name });
                  }}
                >
                  {name}
                </button>
              ))}
            </div>
          </div>

        </div>

        {note && (
          <p className="sheet-note" role="alert">
            {note}
          </p>
        )}
        <div className="sheet-actions">
          <button
            type="button"
            className="sheet-btn sheet-btn-primary"
            onClick={() => {
              onLeave(memo, "done");
              close();
            }}
          >
            {copy.done}
          </button>
          <button
            type="button"
            className="sheet-btn"
            onClick={() => {
              onLeave(memo, "dropped");
              close();
            }}
          >
            {copy.drop}
          </button>
          {pinned && (
            <button type="button" className="sheet-btn" onClick={() => void patch({ pinned: false })}>
              {copy.unpin}
            </button>
          )}
        </div>
      </div>
    </dialog>
  );
}
