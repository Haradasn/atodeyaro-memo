"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { copy } from "@/copy/ja";
import type { MemoDTO } from "@/memos/repo";
import { Composer } from "./Composer";
import { MemoRow } from "./MemoRow";
import { UndoToast } from "./UndoToast";

const UNDO_MS = 5000;
const SAVED_MS = 1500;
const NOTICE_MS = 4000;

type Undo = { memo: MemoDTO; message: string; settled: Promise<boolean> };

function formatToday(): string {
  const parts = new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    month: "numeric",
    day: "numeric",
    weekday: "short",
  }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("month")}/${get("day")}(${get("weekday")})`;
}

const noopSubscribe = () => () => {};

const bySortKey = (a: MemoDTO, b: MemoDTO) => a.sortKey - b.sortKey;

async function patchStatus(id: string, status: "open" | "done" | "dropped"): Promise<Response> {
  return fetch(`/api/memos/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status }),
  });
}

export function HomeShell() {
  // Empty on the server, the Tokyo date on the client: no hydration mismatch.
  const today = useSyncExternalStore(noopSubscribe, formatToday, () => "");
  const [memos, setMemos] = useState<MemoDTO[] | null>(null);
  const [saved, setSaved] = useState(false);
  const [undo, setUndo] = useState<Undo | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lift, setLift] = useState(0);
  const noticeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const undoTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const savedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const toLogin = useCallback(() => window.location.replace("/login"), []);

  const showNotice = useCallback((text: string) => {
    setNotice(text);
    clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), NOTICE_MS);
  }, []);

  // Keep the composer and toasts above the on-screen keyboard.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => setLift(Math.max(0, window.innerHeight - vv.height - vv.offsetTop));
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, []);

  // Load the list; on failure leave it unloaded (never claim "empty") and retry when back online / visible.
  const loaded = memos !== null;
  useEffect(() => {
    if (loaded) return;
    let cancelled = false;
    let inFlight = false;
    async function load() {
      if (inFlight) return;
      inFlight = true;
      try {
        const res = await fetch("/api/memos");
        if (res.status === 401) return toLogin();
        if (!res.ok) throw new Error(String(res.status));
        const { memos } = (await res.json()) as { memos: MemoDTO[] };
        if (!cancelled) setMemos(memos);
      } catch {
        if (!cancelled) showNotice(copy.actionFailed);
      } finally {
        inFlight = false;
      }
    }
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    void load();
    window.addEventListener("online", load);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.removeEventListener("online", load);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [loaded, toLogin, showNotice]);

  useEffect(
    () => () => {
      clearTimeout(undoTimer.current);
      clearTimeout(savedTimer.current);
      clearTimeout(noticeTimer.current);
    },
    [],
  );

  const onSaved = useCallback((memo: MemoDTO) => {
    setMemos((cur) => (cur && cur.some((m) => m.id === memo.id) ? cur : [...(cur ?? []), memo].sort(bySortKey)));
    setSaved(true);
    clearTimeout(savedTimer.current);
    savedTimer.current = setTimeout(() => setSaved(false), SAVED_MS);
  }, []);

  function leave(memo: MemoDTO, status: "done" | "dropped") {
    setMemos((cur) => cur && cur.filter((m) => m.id !== memo.id));
    setNotice(null);
    const settled = patchStatus(memo.id, status).then(
      (res) => {
        if (res.status === 401) toLogin();
        if (res.ok) return true;
        restore(memo);
        return false;
      },
      () => {
        restore(memo);
        return false;
      },
    );
    setUndo({ memo, message: status === "done" ? copy.done : copy.dropped, settled });
    clearTimeout(undoTimer.current);
    undoTimer.current = setTimeout(() => setUndo(null), UNDO_MS);
  }

  function restore(memo: MemoDTO) {
    setMemos((cur) => (cur && !cur.some((m) => m.id === memo.id) ? [...cur, memo].sort(bySortKey) : cur));
    setUndo(null);
    showNotice(copy.actionFailed);
  }

  async function undoLast() {
    if (!undo) return;
    const { memo, settled } = undo;
    clearTimeout(undoTimer.current);
    setUndo(null);
    setMemos((cur) => (cur && !cur.some((m) => m.id === memo.id) ? [...cur, memo].sort(bySortKey) : cur));
    if (!(await settled)) return; // the original change failed and was already rolled back
    try {
      const res = await patchStatus(memo.id, "open");
      if (res.ok) return;
    } catch {}
    setMemos((cur) => cur && cur.filter((m) => m.id !== memo.id));
    showNotice(copy.actionFailed);
  }

  const top = memos?.slice(0, 3) ?? [];
  const rest = memos?.slice(3) ?? [];

  return (
    <main className="home" style={{ "--kb-lift": `${lift}px` } as React.CSSProperties}>
      <header className="home-head">
        <span className="home-date">{today}</span>
        {memos && memos.length > 0 && <span className="meta">{copy.remaining(memos.length)}</span>}
      </header>

      {memos && memos.length === 0 && <p className="home-empty">{copy.empty}</p>}

      {top.length > 0 && (
        <section aria-labelledby="today-top">
          <h2 id="today-top" className="home-top-title">
            {copy.todayTop}
          </h2>
          <ul className="list">
            {top.map((m, i) => (
              <li key={m.id}>
                <MemoRow memo={m} rank={i} onDone={(x) => leave(x, "done")} onDrop={(x) => leave(x, "dropped")} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {rest.length > 0 && (
        <ul className="list list-rest">
          {rest.map((m) => (
            <li key={m.id}>
              <MemoRow memo={m} onDone={(x) => leave(x, "done")} onDrop={(x) => leave(x, "dropped")} />
            </li>
          ))}
        </ul>
      )}

      <div className="toasts">
        {saved && (
          <div className="toast" role="status">
            {copy.saved}
          </div>
        )}
        {undo && <UndoToast message={undo.message} onUndo={undoLast} />}
        {notice && (
          <div className="toast" role="alert">
            {notice}
          </div>
        )}
      </div>

      <Composer onSaved={onSaved} onUnauthorized={toLogin} />
    </main>
  );
}
