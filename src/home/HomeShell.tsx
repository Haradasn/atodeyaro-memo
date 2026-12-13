"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { copy } from "@/copy/ja";
import type { MemoDTO } from "@/memos/repo";
import { readCachedList, writeCachedList } from "./cache";
import { Composer } from "./Composer";
import { MemoRow } from "./MemoRow";
import { applyPending, enqueue, flush, pending, PENDING_PREFIX, removeOp, type OutboxOp } from "./outbox";
import { UndoToast } from "./UndoToast";

const UNDO_MS = 5000;
const SAVED_MS = 1500;
const NOTICE_MS = 4000;

type Undo = { memo: MemoDTO; message: string };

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

const withMemo = (list: MemoDTO[] | null, memo: MemoDTO) =>
  list && list.some((m) => m.id === memo.id) ? list : [...(list ?? []), memo].sort(bySortKey);

const createOpOf = (memo: MemoDTO): OutboxOp => ({
  kind: "create",
  text: memo.rawText,
  idempotencyKey: memo.id.slice(PENDING_PREFIX.length),
});

export function HomeShell() {
  // Empty on the server, the Tokyo date on the client: no hydration mismatch.
  const today = useSyncExternalStore(noopSubscribe, formatToday, () => "");
  // `base` is the last list from the server (or the device cache); `ops` the changes not yet sent.
  // What is shown is always base + ops, so a pending change can never be lost by a refresh.
  const [base, setBase] = useState<MemoDTO[] | null>(null);
  const [ops, setOps] = useState<OutboxOp[]>([]);
  const [saved, setSaved] = useState<string | null>(null);
  const [undo, setUndo] = useState<Undo | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lift, setLift] = useState(0);
  const noticeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const undoTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const savedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const gotServerList = useRef(false);
  const sync = useRef<() => void>(() => {});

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

  // 1. Draw the device copy (plus unsent changes) before touching the network.
  useLayoutEffect(() => {
    // Device-only state: it cannot be read during render (the server render must match), so it is set here, before paint.
    /* eslint-disable react-hooks/set-state-in-effect */
    const cached = readCachedList();
    if (cached) setBase((cur) => cur ?? cached);
    setOps(pending());
    /* eslint-enable react-hooks/set-state-in-effect */
  }, []);

  // 2. Send unsent changes, then fetch the latest list. Repeats on `online` and when the app comes back to the
  //    foreground, and keeps trying until a server list has arrived (a failed first load is never shown as empty).
  useEffect(() => {
    let cancelled = false;
    let running = false;
    let again = false;

    async function send(op: OutboxOp): Promise<boolean> {
      const res =
        op.kind === "create"
          ? await fetch("/api/memos", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ text: op.text, source: "web", idempotencyKey: op.idempotencyKey }),
            })
          : await fetch(`/api/memos/${op.id}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ status: op.status }),
            });
      if (res.status === 401) {
        toLogin();
        return false;
      }
      if (res.ok) {
        // Mirror what the server now has, so the list does not flicker before the refetch.
        if (op.kind === "create") {
          const { memo } = (await res.json()) as { memo: MemoDTO };
          setBase((cur) => withMemo(cur, memo));
        } else if (op.status !== "open") {
          setBase((cur) => cur && cur.filter((m) => m.id !== op.id));
        }
        return true;
      }
      return res.status >= 400 && res.status < 500; // the server refused it for good: drop it; 5xx: try again later
    }

    async function run() {
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        do {
          again = false;
          await flush(send);
          if (cancelled) return;
          setOps(pending());
          try {
            const res = await fetch("/api/memos");
            if (res.status === 401) return toLogin();
            if (!res.ok) throw new Error(String(res.status));
            const { memos } = (await res.json()) as { memos: MemoDTO[] };
            if (cancelled) return;
            gotServerList.current = true;
            setBase(memos);
            writeCachedList(memos);
          } catch {
            // Offline with a device copy is normal; only complain when there is nothing to show.
            if (!cancelled && !gotServerList.current) showNotice(copy.actionFailed);
          }
        } while (again);
      } finally {
        running = false;
      }
    }

    sync.current = () => void run();
    const onVisible = () => {
      if (document.visibilityState === "visible") void run();
    };
    void run();
    window.addEventListener("online", sync.current);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.removeEventListener("online", sync.current);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [toLogin, showNotice]);

  useEffect(
    () => () => {
      clearTimeout(undoTimer.current);
      clearTimeout(savedTimer.current);
      clearTimeout(noticeTimer.current);
    },
    [],
  );

  const flash = useCallback((text: string) => {
    setSaved(text);
    clearTimeout(savedTimer.current);
    savedTimer.current = setTimeout(() => setSaved(null), SAVED_MS);
  }, []);

  const onSaved = useCallback(
    (memo: MemoDTO) => {
      setBase((cur) => withMemo(cur, memo));
      flash(copy.saved);
    },
    [flash],
  );

  const onQueued = useCallback(
    (op: OutboxOp) => {
      enqueue(op);
      setOps(pending());
      flash(copy.savedOnDevice);
    },
    [flash],
  );

  function leave(memo: MemoDTO, status: "done" | "dropped") {
    if (memo.id.startsWith(PENDING_PREFIX)) {
      removeOp(createOpOf(memo)); // never sent: just cancel it
    } else {
      enqueue({ kind: "status", id: memo.id, status });
      sync.current();
    }
    setOps(pending());
    setNotice(null);
    setUndo({ memo, message: status === "done" ? copy.done : copy.dropped });
    clearTimeout(undoTimer.current);
    undoTimer.current = setTimeout(() => setUndo(null), UNDO_MS);
  }

  function undoLast() {
    if (!undo) return;
    const { memo } = undo;
    clearTimeout(undoTimer.current);
    setUndo(null);
    if (memo.id.startsWith(PENDING_PREFIX)) {
      enqueue(createOpOf(memo));
    } else {
      setBase((cur) => withMemo(cur, memo));
      enqueue({ kind: "status", id: memo.id, status: "open" });
    }
    setOps(pending());
    sync.current();
  }

  // Before any server/device list arrives, show only what was written on this device (never an "empty" claim).
  const shown = base ? applyPending(base, ops) : ops.some((o) => o.kind === "create") ? applyPending([], ops) : null;
  const top = shown?.slice(0, 3) ?? [];
  const rest = shown?.slice(3) ?? [];

  return (
    <main className="home" style={{ "--kb-lift": `${lift}px` } as React.CSSProperties}>
      <header className="home-head">
        <span className="home-date">{today}</span>
        {base && shown && shown.length > 0 && <span className="meta">{copy.remaining(shown.length)}</span>}
      </header>

      {base && shown && shown.length === 0 && <p className="home-empty">{copy.empty}</p>}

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
            {saved}
          </div>
        )}
        {undo && <UndoToast message={undo.message} onUndo={undoLast} />}
        {notice && (
          <div className="toast" role="alert">
            {notice}
          </div>
        )}
      </div>

      <Composer onSaved={onSaved} onQueued={onQueued} onUnauthorized={toLogin} />
    </main>
  );
}
