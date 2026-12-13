"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { copy } from "@/copy/ja";
import type { EditableField } from "@/db/schema";
import type { MemoDTO } from "@/memos/repo";
import type { NoteDTO } from "@/notes/repo";
import { formatMemoTime } from "./time";

const NOTE_MAX = 4000;
const POLL_MS = 1500;
const POLL_MAX_MS = 20_000;
const SAME_MS = 4000;
const FLASH_MS = 1500;
const REQUEST_TIMEOUT_MS = 8000;
const KEEP_NEWEST = 2; // from 3 notes on, only the newest two show until 「前の{n}件も見る」

/** Fields the AI may change, as the sheet shows them. */
const FIELDS: [EditableField, string][] = [
  ["title", copy.sheetTitle],
  ["deadline", copy.deadline],
  ["effortMinutes", copy.effort],
  ["category", copy.category],
];

const draftKey = (id: string) => `atodeyaro:note-draft:v1:${id}`;
function readDraft(id: string): string {
  try {
    return localStorage.getItem(draftKey(id)) ?? "";
  } catch {
    return "";
  }
}
function writeDraft(id: string, text: string) {
  try {
    if (text) localStorage.setItem(draftKey(id), text);
    else localStorage.removeItem(draftKey(id));
  } catch {
    // storage unavailable: the draft just does not survive
  }
}

type Phase =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "organizing" }
  | { kind: "changed" } // 「整理し直した」, for a few seconds
  | { kind: "same" } // 「メモに足した。内容はそのまま」, for a few seconds
  | { kind: "kept"; fields: EditableField[] }
  | { kind: "failed" }
  | { kind: "error"; message: string };

type Shown = { id: string; text: string; createdAt: string; pending?: boolean };

type Props = {
  memo: MemoDTO;
  /** Bumps when something outside (the 「AIに任せる」 buttons) asked for another organize pass. */
  watchToken: number;
  /** The memo as the server has it now (the sheet and the list pick it up). */
  onUpdated: (memo: MemoDTO) => void;
  onUnauthorized: () => void;
  /** 「AIに任せる」 for fields; true when it was saved. */
  release: (fields: EditableField[]) => Promise<boolean>;
  /** Fields the AI may be changing right now (the sheet dims them). */
  onOrganizing: (on: boolean) => void;
  /** Fields that just changed (the sheet makes them flash). */
  onFlash: (fields: EditableField[]) => void;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The notes under the quote, the input, and the line that says what the AI is doing with them. */
export function NotesPanel({ memo, watchToken, onUpdated, onUnauthorized, release, onOrganizing, onFlash }: Props) {
  const [text, setText] = useState(() => readDraft(memo.id));
  const [notes, setNotes] = useState<NoteDTO[]>([]);
  const [pending, setPending] = useState<Shown | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const area = useRef<HTMLTextAreaElement>(null);
  const run = useRef(0); // which watch is current; a stale one stops at its next step
  const key = useRef<{ text: string; key: string } | null>(null); // one idempotency key per text, so a resend is not a second note
  const memoRef = useRef(memo);
  useEffect(() => {
    memoRef.current = memo;
  });
  const mounted = useRef(false);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  const later = (fn: () => void, ms: number) => {
    timers.current.push(setTimeout(fn, ms));
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // these refs are meant to be read as they are at unmount
      // eslint-disable-next-line react-hooks/exhaustive-deps
      run.current++;
      // eslint-disable-next-line react-hooks/exhaustive-deps
      timers.current.forEach(clearTimeout);
    };
  }, []);

  // Notes arrive with the single-memo GET (the list only carries how many there are).
  useEffect(() => {
    if (memo.noteCount === 0) return;
    let live = true;
    void (async () => {
      try {
        const res = await fetch(`/api/memos/${memo.id}`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        if (!res.ok || !live) return;
        const body = (await res.json()) as { notes: NoteDTO[] };
        setNotes((cur) => (cur.length >= body.notes.length ? cur : body.notes));
      } catch {
        // offline: the thread shows what it has
      }
    })();
    return () => {
      live = false;
    };
    // only when the sheet opens for this memo
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memo.id]);

  // The textarea grows with its text (CSS caps it at about five lines).
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);

  function changeText(next: string) {
    setText(next);
    setPhase((cur) => (cur.kind === "error" ? { kind: "idle" } : cur));
    writeDraft(memo.id, next);
  }

  function finish(before: MemoDTO, after: MemoDTO) {
    const changed = FIELDS.map(([f]) => f).filter((f) => {
      const a = f === "deadline" ? after.deadline : f === "title" ? after.title : f === "effortMinutes" ? after.effortMinutes : after.category;
      const b = f === "deadline" ? before.deadline : f === "title" ? before.title : f === "effortMinutes" ? before.effortMinutes : before.category;
      return a !== b;
    });
    onOrganizing(false);
    if (changed.length > 0) {
      onFlash(changed);
      later(() => onFlash([]), FLASH_MS);
    }
    if (after.userEdited.length > 0) {
      setPhase({ kind: "kept", fields: after.userEdited });
      return;
    }
    setPhase({ kind: changed.length > 0 ? "changed" : "same" });
    later(() => setPhase((cur) => (cur.kind === "changed" || cur.kind === "same" ? { kind: "idle" } : cur)), SAME_MS);
  }

  /** Polls until the memo is no longer waiting to be organized, it failed, or about 20 s have passed. */
  async function watch(before: MemoDTO) {
    const mine = ++run.current;
    const alive = () => mounted.current && run.current === mine;
    setPhase({ kind: "organizing" });
    onOrganizing(true);
    const stop = Date.now() + POLL_MAX_MS;
    let seen = "";
    while (Date.now() < stop) {
      await sleep(POLL_MS);
      if (!alive()) return;
      let body: { memo: MemoDTO; notes: NoteDTO[] };
      try {
        const res = await fetch(`/api/memos/${before.id}`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        if (res.status === 401) {
          onOrganizing(false);
          onUnauthorized();
          return;
        }
        if (!res.ok) continue;
        body = await res.json();
      } catch {
        continue; // a missed poll: try the next one
      }
      if (!alive()) return;
      const sig = JSON.stringify(body.memo);
      if (sig !== seen) {
        seen = sig;
        onUpdated(body.memo);
        setNotes(body.notes);
      }
      if (body.memo.reorganizeFailed) break;
      if (!body.memo.reorganizing) return finish(before, body.memo);
    }
    // all attempts used, or it never finished: never leave 「整理し直してる…」 on
    onOrganizing(false);
    setPhase({ kind: "failed" });
  }

  // Another part of the sheet (「AIに任せる」) asked for a pass: follow it too.
  useEffect(() => {
    if (watchToken > 0) void watch(memoRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchToken]);

  async function submit() {
    const body = text.trim();
    if (!body || phase.kind === "sending") return;
    if (body.length > NOTE_MAX) {
      setPhase({ kind: "error", message: copy.noteTooLong });
      return;
    }
    if (!navigator.onLine) {
      setPhase({ kind: "error", message: copy.editFailed });
      later(() => setPhase((cur) => (cur.kind === "error" ? { kind: "idle" } : cur)), SAME_MS);
      return;
    }
    if (key.current?.text !== body) key.current = { text: body, key: crypto.randomUUID() };
    const before = memoRef.current;
    run.current++; // an earlier watch is over: this note starts a new pass
    onOrganizing(false);
    setPhase({ kind: "sending" });
    setPending({ id: "pending", text: body, createdAt: new Date().toISOString(), pending: true });
    setText("");
    try {
      const res = await fetch(`/api/memos/${before.id}/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: body, idempotencyKey: key.current.key }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (res.status === 401) {
        if (mounted.current) {
          setPending(null);
          setText((cur) => (cur ? `${body}\n${cur}` : body));
          setPhase({ kind: "idle" });
        }
        onUnauthorized();
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      const saved = (await res.json()) as { memo: MemoDTO; notes: NoteDTO[] };
      key.current = null;
      writeDraft(before.id, "");
      onUpdated(saved.memo);
      if (!mounted.current) return;
      setNotes(saved.notes);
      setPending(null);
      void watch(before);
    } catch {
      if (!mounted.current) return;
      // nothing was saved: the words go back into the input
      setPending(null);
      setText((cur) => {
        const next = cur ? `${body}\n${cur}` : body;
        writeDraft(before.id, next);
        return next;
      });
      setPhase({ kind: "error", message: copy.editFailed });
      later(() => setPhase((cur) => (cur.kind === "error" ? { kind: "idle" } : cur)), SAME_MS);
    }
  }

  async function again() {
    try {
      const res = await fetch(`/api/memos/${memo.id}/organize`, { method: "POST", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      if (res.status === 401) return onUnauthorized();
      if (!res.ok) throw new Error(String(res.status));
      const body = (await res.json()) as { memo: MemoDTO };
      onUpdated(body.memo);
      void watch(memoRef.current);
    } catch {
      setPhase({ kind: "error", message: copy.editFailed });
      later(() => setPhase((cur) => (cur.kind === "error" ? { kind: "failed" } : cur)), SAME_MS);
    }
  }

  const all: Shown[] = pending ? [...notes, pending] : notes;
  const hidden = !expanded && all.length >= KEEP_NEWEST + 1 ? all.length - KEEP_NEWEST : 0;
  const shown = all.slice(hidden);
  const label = (f: EditableField) => FIELDS.find(([x]) => x === f)?.[1] ?? f;

  return (
    <section className="notes" aria-label={copy.noteLabel}>
      {(shown.length > 0 || hidden > 0 || (memo.ambiguousTerms.length > 0 && memo.clarifyQuestion)) && (
        <div className="notes-thread">
          {hidden > 0 && (
            <button type="button" className="prop-text-btn notes-older" onClick={() => setExpanded(true)}>
              {copy.noteOlder(hidden)}
            </button>
          )}
          {shown.map((n) => (
            <div key={n.id} className="notes-item" data-note data-pending={n.pending || undefined}>
              <blockquote className="sheet-quote">{n.text}</blockquote>
              <p className="meta notes-meta">{n.pending ? copy.noteMeta : `${formatMemoTime(n.createdAt)} ${copy.noteMeta}`}</p>
            </div>
          ))}
          {memo.ambiguousTerms.length > 0 && memo.clarifyQuestion && <p className="sheet-clarify">{memo.clarifyQuestion}</p>}
        </div>
      )}

      <div className="notes-input">
        <textarea
          ref={area}
          className="notes-area"
          aria-label={copy.noteLabel}
          placeholder={copy.notePlaceholder}
          rows={1}
          value={text}
          enterKeyHint="send"
          onChange={(e) => changeText(e.target.value)}
        />
        {text.trim() !== "" && (
          <button type="button" className="notes-send" aria-label={copy.noteSend} disabled={phase.kind === "sending"} onClick={() => void submit()}>
            ↑
          </button>
        )}
      </div>

      <p className="notes-state" data-note-state aria-live="polite">
        {phase.kind === "organizing" && <span className="notes-ai">{copy.reorganizing}</span>}
        {phase.kind === "changed" && <span className="notes-ai">{copy.reorganized}</span>}
        {phase.kind === "same" && <span>{copy.reorganizedSame}</span>}
        {phase.kind === "error" && <span role="alert">{phase.message}</span>}
        {phase.kind === "kept" && (
          <>
            <span>{copy.reorganizedKept(phase.fields.map(label).join("・"))}</span>
            <button type="button" className="prop-text-btn prop-ai" onClick={() => void release(phase.fields)}>
              {copy.leaveToAi}
            </button>
          </>
        )}
        {phase.kind === "failed" && (
          <>
            <span>{copy.reorganizeFailed}</span>
            <button type="button" className="prop-text-btn prop-ai" onClick={() => void again()}>
              {copy.reorganizeRetry}
            </button>
          </>
        )}
      </p>
    </section>
  );
}
