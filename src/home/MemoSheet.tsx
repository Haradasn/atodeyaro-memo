"use client";

import { useEffect, useRef, useState } from "react";
import { copy } from "@/copy/ja";
import { TITLE_MAX } from "@/memos/limits";
import type { MemoDTO } from "@/memos/repo";
import type { EditableField } from "@/db/schema";
import { CharsLeft } from "./CharsLeft";
import { NotesPanel } from "./NotesPanel";
import { LeaveToAi, PropertyCard } from "./PropertyCard";
import { formatMemoTime } from "./time";

const CLOSE_DRAG_PX = 100;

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
  const [titleFocused, setTitleFocused] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const [organizing, setOrganizing] = useState(false); // the AI is working on a note: what it may change is dimmed
  const [flash, setFlash] = useState<EditableField[]>([]); // what just changed
  const [watchToken, setWatchToken] = useState(0);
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

  // Outside tap closes the "…" menu (Escape is handled by the dialog's cancel event).
  useEffect(() => {
    if (!menuOpen) return;
    const away = (e: PointerEvent) => {
      if (!menu.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [menuOpen]);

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

  const patch = async (body: object) => {
    const ok = await send("", { method: "PATCH", body });
    if (ok && "release" in body && mounted.current) setWatchToken((n) => n + 1); // 「AIに任せる」 starts another pass: follow it
    return ok;
  };
  const move = (dir: "up" | "down") => send("/move", { method: "POST", body: { dir } });

  const oneLine = (s: string) => s.replace(/\s*[\r\n]+\s*/g, " "); // the title wraps, but holds no line breaks
  const title = oneLine(memo.title ?? memo.rawText);

  async function commitTitle() {
    if (draft === null) return;
    const next = draft.trim();
    if (next.length > TITLE_MAX) return; // not saved and not cut: the words stay, with the count next to them
    if (next && next !== title) await patch({ title: next });
    // keep anything typed while the request was out
    setDraft((cur) => (cur === draft ? null : cur));
  }

  const pinned = memo.pinnedUntil !== null && Date.parse(memo.pinnedUntil) > now;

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
      onCancel={(e) => {
        if (menuOpen) {
          e.preventDefault(); // Escape closes the menu first, not the sheet
          setMenuOpen(false);
        }
      }}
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

        <div className="sheet-body" data-organizing={organizing || undefined}>
          <div className="sheet-title-wrap">
            <div className="sheet-title-grow" data-value={draft ?? title}>
              <textarea
                className="sheet-title"
                rows={1}
                aria-label={copy.sheetTitle}
                value={draft ?? title}
                data-ai={!memo.userEdited.includes("title") || undefined}
                data-flash={flash.includes("title") || undefined}
                enterKeyHint="done"
                onChange={(e) => setDraft(oneLine(e.target.value))}
                onFocus={() => setTitleFocused(true)}
                onBlur={() => {
                  setTitleFocused(false);
                  void commitTitle();
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return; // an IME confirmation, not a save
                  if (e.key === "Enter") {
                    e.preventDefault(); // saves instead of breaking the line
                    e.currentTarget.blur();
                  } else if (e.key === "Escape" && draft !== null) {
                    e.preventDefault(); // cancels the edit, not the sheet
                    setDraft(null);
                  }
                }}
              />
            </div>
            {draft !== null && <CharsLeft text={draft} max={TITLE_MAX} />}
            {titleFocused && memo.userEdited.includes("title") && (
              <LeaveToAi
                field="title"
                patch={(body) => {
                  setDraft(null);
                  return patch(body);
                }}
                keepFocus
              />
            )}
          </div>

          <blockquote className="sheet-quote" aria-label={copy.sheetOriginal}>
            {memo.rawText}
          </blockquote>

          <p className="sheet-clues meta">
            <span>{formatMemoTime(memo.createdAt)}</span>
            {memo.place && <span>{`${copy.sheetPlace}: ${memo.place}`}</span>}
          </p>

          <NotesPanel
            memo={memo}
            watchToken={watchToken}
            onUpdated={onUpdated}
            onUnauthorized={onUnauthorized}
            release={(fields) => patch({ release: fields })}
            onOrganizing={setOrganizing}
            onFlash={setFlash}
          />

          <PropertyCard memo={memo} patch={patch} flash={flash} />

          <section className="sheet-rank" aria-label={copy.sheetReason}>
            <p className="sheet-reason">{memo.priorityReason}</p>
            <button type="button" className="sheet-icon-btn" aria-label={copy.moveUp} disabled={!canUp} onClick={() => void move("up")}>
              ↑
            </button>
            <button type="button" className="sheet-icon-btn" aria-label={copy.moveDown} disabled={!canDown} onClick={() => void move("down")}>
              ↓
            </button>
          </section>
        </div>

        {note && (
          <p className="sheet-note" role="alert">
            {note}
          </p>
        )}
        <div className="sheet-actions">
          <button
            type="button"
            className="sheet-btn sheet-btn-primary sheet-done"
            onClick={() => {
              onLeave(memo, "done");
              close();
            }}
          >
            {copy.done}
          </button>
          <div className="sheet-more" ref={menu}>
            <button
              type="button"
              className="sheet-btn sheet-more-btn"
              aria-label={copy.moreActions}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((v) => !v)}
            >
              …
            </button>
            {menuOpen && (
              <div className="menu-pop sheet-menu" role="menu">
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  onClick={() => {
                    onLeave(memo, "dropped");
                    close();
                  }}
                >
                  {copy.drop}
                </button>
                {pinned && (
                  <button
                    type="button"
                    role="menuitem"
                    className="menu-item"
                    onClick={() => {
                      setMenuOpen(false);
                      void patch({ pinned: false });
                    }}
                  >
                    {copy.unpin}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </dialog>
  );
}
