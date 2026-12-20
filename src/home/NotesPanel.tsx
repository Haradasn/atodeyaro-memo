"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { copy } from "@/copy/ja";
import type { EditableField } from "@/db/schema";
import { NOTE_TEXT_MAX } from "@/memos/limits";
import type { MemoDTO } from "@/memos/repo";
import type { NoteDTO } from "@/notes/repo";
import { CharsLeft } from "./CharsLeft";
import { formatMemoTime } from "./time";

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

const keyKey = (id: string) => `atodeyaro:note-key:v1:${id}`;
type SendKey = { text: string; key: string };
/** The idempotency key of the last send attempt, kept with the draft so a resend after reopening is not a second note. */
function readKey(id: string): SendKey | null {
  try {
    const v = JSON.parse(localStorage.getItem(keyKey(id)) ?? "null") as SendKey | null;
    return v && typeof v.text === "string" && typeof v.key === "string" ? v : null;
  } catch {
    return null;
  }
}
function writeKey(id: string, v: SendKey | null) {
  try {
    if (v) localStorage.setItem(keyKey(id), JSON.stringify(v));
    else localStorage.removeItem(keyKey(id));
  } catch {
    // storage unavailable: a resend after reopening may duplicate
  }
}

type Phase =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "organizing" }
  | { kind: "changed" } // 「整理し直した」, for a few seconds
  | { kind: "same" } // 「メモに足した。内容はそのまま」, for a few seconds
  | { kind: "kept"; fields: EditableField[]; changed: boolean }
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
  const key = useRef<SendKey | null>(null); // one idempotency key per text, so a resend is not a second note
  const latest = useRef(text); // what the input holds right now (for after an await)
  const againBusy = useRef(false);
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

  // Reopened while a pass is still running (or after one failed): pick the thread back up.
  useEffect(() => {
    key.current = readKey(memo.id);
    const m = memoRef.current;
    if (m.reorganizeFailed) setPhase({ kind: "failed" });
    else if (m.reorganizing) void watch(m);
    // only when the sheet opens for this memo
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memo.id]);

  // The textarea grows with its text (CSS caps it at about five lines).
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + (el.offsetHeight - el.clientHeight)}px`; // border-box: add the borders
  }, [text]);

  function changeText(next: string) {
    latest.current = next;
    key.current = null; // new words are a new note
    writeKey(memo.id, null);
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
      setPhase({ kind: "kept", fields: after.userEdited, changed: changed.length > 0 });
      return;
    }
    setPhase({ kind: changed.length > 0 ? "changed" : "same" });
    later(() => setPhase((cur) => (cur.kind === "changed" || cur.kind === "same" ? { kind: "idle" } : cur)), SAME_MS);
  }

  /** One GET of the memo: its state, "unauthorized", or null when it could not be read. */
  async function fetchState(id: string): Promise<{ memo: MemoDTO; notes: NoteDTO[] } | "unauthorized" | null> {
    try {
      const res = await fetch(`/api/memos/${id}`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      if (res.status === 401) return "unauthorized";
      return res.ok ? ((await res.json()) as { memo: MemoDTO; notes: NoteDTO[] }) : null;
    } catch {
      return null; // a missed poll: the next one tries again
    }
  }

  /**
   * Polls until the memo is no longer waiting to be organized, it failed, or about 20 s have passed.
   * A plain timeout says nothing (one last look first): only reorganizeFailed is shown as a failure,
   * and reopening the sheet picks a still-running pass back up.
   */
  async function watch(before: MemoDTO) {
    const mine = ++run.current;
    const alive = () => mounted.current && run.current === mine;
    setPhase({ kind: "organizing" });
    onOrganizing(true);
    const stop = Date.now() + POLL_MAX_MS;
    let seen = "";
    let last: { memo: MemoDTO; notes: NoteDTO[] } | null = null;
    for (let final = false; !final; ) {
      final = Date.now() >= stop;
      await sleep(POLL_MS);
      if (!alive()) return;
      const got = await fetchState(before.id);
      if (!alive()) return;
      if (got === "unauthorized") {
        onOrganizing(false);
        setPhase({ kind: "idle" });
        onUnauthorized();
        return;
      }
      if (!got) continue;
      last = got;
      const sig = JSON.stringify(got.memo);
      if (sig !== seen) {
        seen = sig;
        onUpdated(got.memo);
        setNotes(got.notes);
      }
      if (got.memo.reorganizeFailed || !got.memo.reorganizing) break;
    }
    onOrganizing(false); // never leave 「整理し直してる…」 on
    if (last?.memo.reorganizeFailed) setPhase({ kind: "failed" });
    else if (last && !last.memo.reorganizing) finish(before, last.memo);
    else setPhase({ kind: "idle" });
  }

  // Another part of the sheet (「AIに任せる」) asked for a pass: follow it too.
  useEffect(() => {
    if (watchToken > 0) void watch(memoRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchToken]);

  /** A send that saved nothing: the words go back in front of whatever was typed since. */
  function restore(body: string) {
    const next = latest.current ? `${body}\n${latest.current}` : body;
    latest.current = next;
    writeDraft(memo.id, next);
    setText(next);
  }

  async function submit() {
    const body = text.trim();
    if (!body || phase.kind === "sending") return;
    if (body.length > NOTE_TEXT_MAX) {
      setPhase({ kind: "error", message: copy.noteTooLong });
      return;
    }
    if (!navigator.onLine) {
      setPhase({ kind: "error", message: copy.editFailed });
      later(() => setPhase((cur) => (cur.kind === "error" ? { kind: "idle" } : cur)), SAME_MS);
      return;
    }
    if (key.current?.text !== body) key.current = { text: body, key: crypto.randomUUID() };
    writeKey(memo.id, key.current);
    const before = memoRef.current;
    run.current++; // an earlier watch is over: this note starts a new pass
    onOrganizing(false);
    setPhase({ kind: "sending" });
    setPending({ id: "pending", text: body, createdAt: new Date().toISOString(), pending: true });
    latest.current = "";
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
          restore(body);
          setPhase({ kind: "idle" });
        }
        onUnauthorized();
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      const saved = (await res.json()) as { memo: MemoDTO; notes: NoteDTO[] };
      key.current = null;
      writeKey(before.id, null);
      writeDraft(before.id, latest.current); // anything typed while it was going out stays as the next draft
      onUpdated(saved.memo);
      if (!mounted.current) return;
      area.current?.blur(); // the keyboard drops, so the state line and the rows are in view
      setNotes(saved.notes);
      setPending(null);
      void watch(before);
    } catch {
      if (!mounted.current) return;
      // nothing was saved: the words go back into the input
      setPending(null);
      restore(body);
      setPhase({ kind: "error", message: copy.editFailed });
      later(() => setPhase((cur) => (cur.kind === "error" ? { kind: "idle" } : cur)), SAME_MS);
    }
  }

  async function again() {
    if (againBusy.current) return;
    againBusy.current = true;
    setPhase({ kind: "organizing" });
    onOrganizing(true);
    try {
      const res = await fetch(`/api/memos/${memo.id}/organize`, { method: "POST", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      if (res.status === 401) {
        onOrganizing(false);
        setPhase({ kind: "idle" });
        return onUnauthorized();
      }
      if (!res.ok) throw new Error(String(res.status));
      const body = (await res.json()) as { memo: MemoDTO };
      onUpdated(body.memo);
      againBusy.current = false;
      void watch(memoRef.current);
    } catch {
      onOrganizing(false);
      setPhase({ kind: "error", message: copy.editFailed });
      later(() => setPhase((cur) => (cur.kind === "error" ? { kind: "failed" } : cur)), SAME_MS);
    } finally {
      againBusy.current = false;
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
          onChange={(e) => changeText(e.target.value)}
        />
        {text.trim() !== "" && (
          <button type="button" className="notes-send" disabled={phase.kind === "sending"} onClick={() => void submit()}>
            {copy.noteSend}
          </button>
        )}
      </div>

      {text.trim() !== "" && <CharsLeft text={text} max={NOTE_TEXT_MAX} />}

      <p className="notes-state" data-note-state aria-live="polite">
        {phase.kind === "organizing" && <span className="notes-ai">{copy.reorganizing}</span>}
        {phase.kind === "changed" && <span className="notes-ai">{copy.reorganized}</span>}
        {phase.kind === "same" && <span>{copy.reorganizedSame}</span>}
        {phase.kind === "error" && <span>{phase.message}</span>}
        {phase.kind === "kept" && (
          <>
            <span>{(phase.changed ? copy.reorganizedKept : copy.notedKept)(phase.fields.map(label).join("・"))}</span>
            {phase.fields.length === 1 && ( // one field: release it here; with several, each row has its own 「AIに任せる」
              <button type="button" className="prop-text-btn prop-ai" onClick={() => void release(phase.fields)}>
                {copy.leaveToAi}
              </button>
            )}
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
