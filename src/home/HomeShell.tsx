"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { categoryOrder, copy } from "@/copy/ja";
import type { MemoDTO } from "@/memos/repo";
import { prefetchRegisterOptions, preloadPasskeyLib, registerPasskey } from "@/passkeys/client";
import { OFFER_FLAG, OFFER_LATER, usePasskeySupport } from "@/passkeys/support";
import { readCachedList, readView, writeCachedList, writeView, type View } from "./cache";
import { Composer } from "./Composer";
import { HeaderMenu } from "./HeaderMenu";
import { MemoRow } from "./MemoRow";
import { MemoSheet } from "./MemoSheet";
import { PasskeyOffer } from "./PasskeyOffer";
import { PullIndicator } from "./PullIndicator";
import { usePullToRefresh } from "./usePullToRefresh";
import { NotifyOffer } from "./NotifyOffer";
import { enablePush, NOTIFY_LATER, pushState, sendTestPush, type PushState } from "@/notify/client";
import { applyPending, enqueue, flush, pending, PENDING_PREFIX, removeOp, type OutboxOp } from "./outbox";
import { PERMANENT, requestOp } from "./sendStatus";
import { UndoToast } from "./UndoToast";

const UNDO_MS = 5000;
const SAVED_MS = 1500;
const NOTICE_MS = 4000;
const POLL_MS = 3000;
const MAX_POLLS = 10; // per pending episode

type Undo = { memo: MemoDTO; message: string; hint?: string };

const CHECK_MS = 250; // how long a completed row stays to finish drawing its check

const HINT_KEY = "atodeyaro:hint:history:v1";
const HINT_TIMES = 3;

/** True for the first few completions on this device (counted in localStorage; any failure just means no hint). */
function takeHistoryHint(): boolean {
  try {
    const n = Number(localStorage.getItem(HINT_KEY)) || 0;
    if (n >= HINT_TIMES) return false;
    localStorage.setItem(HINT_KEY, String(n + 1));
    return true;
  } catch {
    return false;
  }
}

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

/** Reads (and always clears) the flag a password login left; true if the offer should show on this device. */
function takePasskeyOffer(): boolean {
  try {
    const flagged = sessionStorage.getItem(OFFER_FLAG) !== null;
    sessionStorage.removeItem(OFFER_FLAG);
    return flagged && localStorage.getItem(OFFER_LATER) === null;
  } catch {
    return false;
  }
}

const noopSubscribe = () => () => {};

const bySortKey = (a: MemoDTO, b: MemoDTO) => a.sortKey - b.sortKey;

const withMemo = (list: MemoDTO[], memo: MemoDTO) =>
  list.some((m) => m.id === memo.id) ? list : [...list, memo].sort(bySortKey);

const createOpOf = (memo: MemoDTO): Extract<OutboxOp, { kind: "create" }> => ({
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
  // Memos this session created or restored that a server list might not show yet (a GET started before them
  // must not make them vanish). Cleared by the first list fetched after the last such change.
  const [adds, setAdds] = useState<MemoDTO[]>([]);
  // Memos the user just edited or moved (the server's answer). They win over `base` until a list fetched after
  // the edit arrives, so a GET that started earlier cannot show the old values again.
  const [edits, setEdits] = useState<MemoDTO[]>([]);
  const [openId, setOpenId] = useState<string | null>(null); // the memo whose detail sheet is open
  const [ops, setOps] = useState<OutboxOp[]>([]);
  const [saved, setSaved] = useState<string | null>(null);
  const [undo, setUndo] = useState<Undo | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lift, setLift] = useState({ toasts: 0, composer: 0 }); // px above the bottom: toasts follow any focused field, the composer only its own
  const [view, setView] = useState<View>("priority");
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [episode, setEpisode] = useState(0); // bumped when a memo is saved: a new pending episode, a fresh poll budget
  const [now, setNow] = useState(0); // when the list on screen was fetched (pins are judged against it)
  const [leaving, setLeaving] = useState(false); // a logout is in progress
  const [offer, setOffer] = useState(false); // the one-time 「Face IDで入れるようにする？」 card
  const [registering, setRegistering] = useState(false);
  const passkeys = usePasskeySupport();
  const [push, setPush] = useState<PushState | null>(null);
  const [notifyCard, setNotifyCard] = useState(false);
  const [enabling, setEnabling] = useState(false);
  const [wantOpen, setWantOpen] = useState<string | null>(null); // ?memo=<id> from a reminder notification
  // Memos just completed from the circle: already queued, but kept on screen while the check is drawn.
  const [fading, setFading] = useState<MemoDTO[]>([]);
  const noticeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const undoTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const savedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const gotServerList = useRef(false);
  const haveList = useRef(false); // a list (device copy or server) is on screen
  const generation = useRef(0); // bumped by each local create/restore; a GET started earlier must not erase it
  const sending = useRef(new Set<string>()); // keys of creates whose POST is in flight
  const realIds = useRef(new Map<string, string>()); // idempotencyKey -> server id, for creates already sent
  const cancelledCreates = useRef(new Map<string, "done" | "dropped">()); // creates cancelled while their POST was in flight
  const sync = useRef<() => Promise<boolean>>(async () => true); // resolves false when the list could not be read
  const leavingRef = useRef(false);
  const fadingIds = useRef(new Set<string>()); // completed from the circle, still drawn for a moment: no second status
  const fadeTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const toLogin = useCallback(() => window.location.replace("/login"), []);

  const showNotice = useCallback((text: string) => {
    setNotice(text);
    clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), NOTICE_MS);
  }, []);

  // Keep the composer and toasts above the on-screen keyboard. Only while a text field has focus (the keyboard is
  // up): iOS also moves the visual viewport on a bounce or when the address bar grows, and that must not lift
  // anything. The composer itself moves only for its own focus.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const inComposer = (el: EventTarget | Element | null) => el instanceof Element && el.closest(".composer") !== null;
    const isField = (el: EventTarget | Element | null) =>
      el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el instanceof HTMLElement && el.isContentEditable);
    const measure = (el: EventTarget | Element | null) => {
      const up = isField(el) ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0;
      setLift({ toasts: up, composer: inComposer(el) ? up : 0 });
    };
    const update = () => measure(document.activeElement);
    const onFocusOut = (e: FocusEvent) => measure(e.relatedTarget); // focus is moving to relatedTarget (null: nowhere)
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    document.addEventListener("focusin", update);
    document.addEventListener("focusout", onFocusOut);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      document.removeEventListener("focusin", update);
      document.removeEventListener("focusout", onFocusOut);
    };
  }, []);

  // 1. Draw the device copy (plus unsent changes) before touching the network.
  useLayoutEffect(() => {
    // Device-only state: it cannot be read during render (the server render must match), so it is set here, before paint.
    /* eslint-disable react-hooks/set-state-in-effect */
    const cached = readCachedList();
    if (cached) {
      haveList.current = true;
      setBase((cur) => cur ?? cached);
    }
    setOps(pending());
    setView(readView());
    setNow(Date.now());
    /* eslint-enable react-hooks/set-state-in-effect */
  }, []);

  // 2. Send unsent changes, then fetch the latest list. Repeats on `online` and when the app comes back to the
  //    foreground, and keeps trying until a server list has arrived (a failed first load is never shown as empty).
  useEffect(() => {
    let cancelled = false;
    let running = false;
    let again = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    let noticed = false;

    async function send(op: OutboxOp): Promise<boolean> {
      if (op.kind === "create") sending.current.add(op.idempotencyKey);
      try {
        return await sendOp(op);
      } finally {
        if (op.kind === "create") sending.current.delete(op.idempotencyKey);
      }
    }

    async function sendOp(op: OutboxOp): Promise<boolean> {
      const res = await requestOp(op);
      if (res.status === 401) {
        toLogin();
        return false;
      }
      if (res.ok) {
        // Mirror what the server now has and clear the op in one step, so the list never shows both
        // the pending copy and the real memo (and never flickers before the refetch).
        removeOp(op);
        if (op.kind === "create") {
          const { memo } = (await res.json()) as { memo: MemoDTO };
          realIds.current.set(op.idempotencyKey, memo.id);
          const gone = cancelledCreates.current.get(op.idempotencyKey);
          if (gone) {
            cancelledCreates.current.delete(op.idempotencyKey);
            enqueue({ kind: "status", id: memo.id, status: gone });
            again = true; // the flush in progress does not know about it yet
          } else {
            generation.current++;
            setEpisode((e) => e + 1);
            setAdds((cur) => withMemo(cur, memo));
          }
        } else if (op.status !== "open") {
          setBase((cur) => cur && cur.filter((m) => m.id !== op.id));
          setAdds((cur) => cur.filter((m) => m.id !== op.id));
          setEdits((cur) => cur.filter((m) => m.id !== op.id));
        }
        setOps(pending());
        return true;
      }
      if (PERMANENT.has(res.status)) {
        if (op.kind === "create") showNotice(copy.createDiscarded);
        return true; // the server refused it for good: drop it
      }
      return false; // 5xx, 408, 429, ...: keep it and try again later
    }

    // The loop in progress (if any): a second caller joins it and gets its outcome, not a made-up success.
    let inflight: Promise<boolean> = Promise.resolve(true);
    function run(): Promise<boolean> {
      if (running) {
        again = true; // the loop already going will read the list again
        return inflight;
      }
      inflight = loop();
      return inflight;
    }

    async function loop(): Promise<boolean> {
      running = true;
      let ok = true;
      try {
        do {
          again = false;
          await flush(send);
          if (cancelled) return true;
          setOps(pending());
          const startedAt = generation.current;
          try {
            const res = await fetch("/api/memos");
            if (res.status === 401) {
              toLogin();
              return true;
            }
            if (!res.ok) throw new Error(String(res.status));
            const { memos } = (await res.json()) as { memos: MemoDTO[] };
            if (cancelled) return true;
            ok = true;
            gotServerList.current = true;
            haveList.current = true;
            attempts = 0;
            noticed = false;
            clearTimeout(retry);
            setBase(memos);
            setNow(Date.now());
            if (startedAt === generation.current) {
              setAdds([]);
              setEdits([]);
            }
            writeCachedList(memos);
          } catch {
            ok = false;
            // Offline with a device copy is normal; only complain when there is nothing to show.
            if (!cancelled && !gotServerList.current) {
              if (!noticed && !haveList.current) showNotice(copy.actionFailed);
              noticed = true;
              // keep trying (with backoff) until a server list has arrived
              clearTimeout(retry);
              retry = setTimeout(() => void run(), Math.min(30_000, 3000 * 2 ** attempts++));
            }
          }
        } while (again);
        return ok;
      } finally {
        running = false;
      }
    }

    sync.current = run;
    const onOnline = () => void run();
    const onVisible = () => {
      if (document.visibilityState === "visible") void run();
    };
    void run();
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      clearTimeout(retry);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [toLogin, showNotice]);

  useEffect(
    () => () => {
      clearTimeout(undoTimer.current);
      clearTimeout(savedTimer.current);
      clearTimeout(noticeTimer.current);
      fadeTimers.current.forEach((t) => clearTimeout(t));
    },
    [],
  );

  const pulled = usePullToRefresh(() => sync.current());

  const flash = useCallback((text: string) => {
    setSaved(text);
    clearTimeout(savedTimer.current);
    savedTimer.current = setTimeout(() => setSaved(null), SAVED_MS);
  }, []);

  // Right after a password login, offer Face ID once. (Read in a timeout so a dev double-mount does not eat the flag.)
  useEffect(() => {
    const id = setTimeout(() => {
      if (passkeys && takePasskeyOffer()) setOffer(true);
    }, 0);
    return () => clearTimeout(id);
  }, [passkeys]);

  useEffect(() => {
    if (passkeys) preloadPasskeyLib();
  }, [passkeys]);
  useEffect(() => {
    if (offer) void prefetchRegisterOptions(); // ready before 「する」 is tapped
  }, [offer]);

  const registerFaceId = useCallback(async () => {
    setRegistering(true);
    const r = await registerPasskey();
    setRegistering(false);
    if (r !== "retry") setOffer(false); // keep the card so 「もう一度押して」 has something to press
    if (r === "ok") flash(copy.passkeyRegistered);
    else if (r === "retry") showNotice(copy.passkeyRetry);
    else if (r === "failed") showNotice(copy.passkeyRegisterFailed);
  }, [flash, showNotice]);

  const offerLater = useCallback(() => {
    setOffer(false);
    try {
      localStorage.setItem(OFFER_LATER, "1");
    } catch {
      /* the card may then come back after the next password login */
    }
  }, []);

  // Push: learn this device's state; offer it once on the home (not again after 「あとで」).
  useEffect(() => {
    let alive = true;
    void pushState().then((st) => {
      if (!alive) return;
      setPush(st);
      let later = false;
      try {
        later = localStorage.getItem(NOTIFY_LATER) !== null;
      } catch {
        /* treat as not dismissed */
      }
      setNotifyCard(st === "off" && !later);
    });
    return () => {
      alive = false;
    };
  }, []);

  const turnOnPush = useCallback(async () => {
    if (push === "install") return showNotice(copy.notifyInstall);
    if (push === "denied") return showNotice(copy.notifyDenied);
    setEnabling(true);
    const r = await enablePush();
    setEnabling(false);
    if (r === "on") {
      setPush("on");
      setNotifyCard(false);
      flash(copy.notifyEnabled);
    } else if (r === "denied") {
      setPush("denied");
      setNotifyCard(false);
      showNotice(copy.notifyDenied);
    } else showNotice(copy.notifyFailed);
  }, [push, flash, showNotice]);

  const testPush = useCallback(async () => {
    const n = await sendTestPush();
    if (n === null) showNotice(copy.actionFailed);
    else if (n === 0) {
      setPush("off");
      showNotice(copy.notifyTestNone);
    } else flash(copy.notifyTestSent);
  }, [flash, showNotice]);

  const notifyLater = useCallback(() => {
    setNotifyCard(false);
    try {
      localStorage.setItem(NOTIFY_LATER, "1");
    } catch {
      /* the card may come back next time */
    }
  }, []);

  // A reminder notification opens /?memo=<id>: open that memo's sheet once it is in the list.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("memo");
    if (!id) return;
    window.history.replaceState(null, "", "/");
    setWantOpen(id); // eslint-disable-line react-hooks/set-state-in-effect -- read from the URL once, on the client
  }, []);

  const onSaved = useCallback(
    (memo: MemoDTO) => {
      generation.current++;
      setEpisode((e) => e + 1);
      setAdds((cur) => withMemo(cur, memo));
      flash(copy.saved);
      if (!gotServerList.current) sync.current(); // no real list yet: keep trying for one
    },
    [flash],
  );

  const onQueued = useCallback(
    (op: OutboxOp) => {
      if (!enqueue(op)) {
        removeOp(op); // not durable: do not claim it was saved
        return false;
      }
      setOps(pending());
      flash(copy.savedOnDevice);
      return true;
    },
    [flash],
  );

  const onUpdated = useCallback((memo: MemoDTO) => {
    generation.current++;
    setEdits((cur) => [...cur.filter((m) => m.id !== memo.id), memo]);
    // keep the device copy in step too (the same replacement, so an offline start shows the edit)
    setBase((cur) => {
      if (!cur) return cur;
      const next = cur.map((m) => (m.id === memo.id ? memo : m));
      writeCachedList(next);
      return next;
    });
  }, []);

  function leave(memo: MemoDTO, status: "done" | "dropped") {
    if (fadingIds.current.has(memo.id)) return; // already completed; a swipe on the fading row must not add a second op
    if (memo.id.startsWith(PENDING_PREFIX)) {
      const create = createOpOf(memo);
      removeOp(create); // cancels it if it is still waiting
      const realId = realIds.current.get(create.idempotencyKey);
      if (realId) {
        // already sent: the real memo exists
        enqueue({ kind: "status", id: realId, status });
        sync.current();
      } else if (sending.current.has(create.idempotencyKey)) {
        // its POST is in flight (or its answer is being read): undo it as soon as the real id is known
        cancelledCreates.current.set(create.idempotencyKey, status);
      }
    } else {
      enqueue({ kind: "status", id: memo.id, status });
      sync.current();
    }
    setOps(pending());
    setNotice(null);
    setUndo({
      memo,
      message: status === "done" ? copy.done : copy.dropped,
      hint: status === "done" && takeHistoryHint() ? copy.historyHint : undefined,
    });
    clearTimeout(undoTimer.current);
    undoTimer.current = setTimeout(() => setUndo(null), UNDO_MS);
  }

  function complete(memo: MemoDTO) {
    leave(memo, "done"); // queued at once; only the removal is delayed
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    fadingIds.current.add(memo.id);
    setFading((cur) => [...cur.filter((m) => m.id !== memo.id), memo]);
    const timer = setTimeout(() => {
      fadeTimers.current.delete(memo.id);
      fadingIds.current.delete(memo.id);
      setFading((cur) => cur.filter((m) => m.id !== memo.id));
    }, CHECK_MS);
    fadeTimers.current.set(memo.id, timer);
  }

  function undoLast() {
    if (!undo) return;
    const { memo } = undo;
    // The row is back for good: it may be completed again, so end its fade now.
    clearTimeout(fadeTimers.current.get(memo.id));
    fadeTimers.current.delete(memo.id);
    fadingIds.current.delete(memo.id);
    setFading((cur) => cur.filter((m) => m.id !== memo.id));
    clearTimeout(undoTimer.current);
    setUndo(null);
    if (memo.id.startsWith(PENDING_PREFIX)) {
      const create = createOpOf(memo);
      const key = create.idempotencyKey;
      const realId = realIds.current.get(key);
      cancelledCreates.current.delete(key);
      if (realId) enqueue({ kind: "status", id: realId, status: "open" });
      else enqueue(create);
    } else {
      generation.current++;
      setAdds((cur) => withMemo(cur, memo));
      enqueue({ kind: "status", id: memo.id, status: "open" });
    }
    setOps(pending());
    sync.current();
  }

  // Before any server/device list arrives, show only what was written on this device (never an "empty" claim).
  const merged = base ? [...base, ...adds.filter((a) => !base.some((b) => b.id === a.id))] : adds;
  const known = merged.map((m) => edits.find((e) => e.id === m.id) ?? m).sort(bySortKey);
  const shown = base || known.length > 0 || ops.some((o) => o.kind === "create") ? applyPending(known, ops) : null;
  // What is drawn: the list plus rows that are still finishing their completion animation (same place as before).
  const drawn =
    shown && fading.length > 0
      ? [...shown, ...fading.filter((f) => !shown.some((m) => m.id === f.id))].sort(bySortKey)
      : shown;
  const top = view === "priority" ? (drawn?.slice(0, 3) ?? []) : [];
  const rest = view === "priority" ? (drawn?.slice(3) ?? []) : [];
  const waiting = shown?.some((m) => m.organizeStatus === "pending" && !m.id.startsWith(PENDING_PREFIX)) ?? false;

  // While the server is still organizing something, ask for the list again (the same GET/merge path as everything
  // else). Paused while offline or in the background; gives up after MAX_POLLS so a stuck memo cannot poll forever.
  useEffect(() => {
    leavingRef.current = leaving;
  }, [leaving]);

  useEffect(() => {
    if (!waiting) return;
    let polls = 0; // the budget belongs to this pending episode (it ends when nothing is pending or a memo is saved)
    const id = setInterval(() => {
      if (document.hidden || !navigator.onLine || leavingRef.current) return;
      sync.current();
      if (++polls >= MAX_POLLS) clearInterval(id);
    }, POLL_MS);
    return () => clearInterval(id);
  }, [waiting, episode]);

  function chooseView(next: View) {
    setView(next);
    writeView(next);
  }

  function toggleGroup(name: string) {
    setCollapsed((cur) => {
      const next = new Set(cur);
      if (!next.delete(name)) next.add(name);
      return next;
    });
  }

  // A memo that was only written on this device (not on the server yet) has nothing to edit: its row does not open.
  const openMemo = (m: MemoDTO) => {
    if (m.id.startsWith(PENDING_PREFIX)) flash(copy.notSentYet);
    else setOpenId(m.id);
  };
  if (wantOpen && shown?.some((m) => m.id === wantOpen)) {
    setOpenId(wantOpen);
    setWantOpen(null);
  }
  const openIndex = openId && shown ? shown.findIndex((m) => m.id === openId) : -1;
  if (openId && shown && openIndex < 0) setOpenId(null); // it left the list (done elsewhere): nothing to show
  const row = (m: MemoDTO, rank?: number) => (
    <li key={m.id}>
      <MemoRow
        memo={m}
        rank={rank}
        onDone={(x) => leave(x, "done")}
        onComplete={complete}
        completing={fading.some((f) => f.id === m.id) && !shown?.some((s) => s.id === m.id)}
        onDrop={(x) => leave(x, "dropped")}
        onOpen={openMemo}
        now={now}
      />
    </li>
  );
  const groups = categoryOrder.map((name) => ({
    name,
    items: (drawn ?? []).filter((m) => (categoryOrder.find((c) => c === m.category) ?? copy.fallbackCategory) === name),
  }));

  return (
    <main className="home" style={{ "--kb-lift": `${lift.toasts}px`, "--composer-lift": `${lift.composer}px` } as React.CSSProperties}>
      <PullIndicator {...pulled} />
      <header className="home-head">
        <span className="home-date">{today}</span>
        {base && shown && shown.length > 0 && <span className="meta">{copy.remaining(shown.length)}</span>}
        <HeaderMenu
          onBusy={setLeaving}
          onFailed={() => showNotice(copy.logoutFailed)}
          onPasskey={() => void registerFaceId()}
          push={push}
          onNotify={() => void turnOnPush()}
          onTestPush={() => void testPush()}
        />
      </header>

      {notifyCard && !offer && <NotifyOffer busy={enabling} onYes={() => void turnOnPush()} onLater={notifyLater} />}
      {offer && <PasskeyOffer busy={registering} onYes={() => void registerFaceId()} onLater={offerLater} />}

      {base && shown && shown.length === 0 && (
        <div className="home-empty">
          <svg className="home-empty-mark" viewBox="0 0 40 40" width="40" height="40" aria-hidden="true">
            <circle cx="20" cy="20" r="17" fill="none" stroke="currentColor" strokeWidth="2.5" />
          </svg>
          <p className="home-empty-title">{copy.empty}</p>
          <p className="home-empty-sub">{copy.emptyHint}</p>
        </div>
      )}

      {shown && shown.length > 0 && (
        <div className="view-switch" role="group" aria-label={copy.viewSwitch}>
          <button type="button" aria-pressed={view === "priority"} onClick={() => chooseView("priority")}>
            {copy.viewPriority}
          </button>
          <button type="button" aria-pressed={view === "category"} onClick={() => chooseView("category")}>
            {copy.viewCategory}
          </button>
        </div>
      )}

      {top.length > 0 && (
        <section aria-labelledby="today-top">
          <h2 id="today-top" className="home-top-title">
            {copy.todayTop}
          </h2>
          <ul className="list">{top.map((m, i) => row(m, i))}</ul>
        </section>
      )}

      {rest.length > 0 && <ul className="list list-rest">{rest.map((m) => row(m))}</ul>}

      {view === "category" &&
        groups
          .filter((g) => g.items.length > 0)
          .map((g) => (
            <section key={g.name} aria-label={g.name}>
              <h2 className="home-top-title">
                <button
                  type="button"
                  className="group-head"
                  aria-expanded={!collapsed.has(g.name)}
                  onClick={() => toggleGroup(g.name)}
                >
                  <span>{g.name}</span>
                  <span className="meta">{copy.groupCount(g.items.length)}</span>
                </button>
              </h2>
              {!collapsed.has(g.name) && <ul className="list">{g.items.map((m) => row(m))}</ul>}
            </section>
          ))}

      <div className="toasts">
        {saved && (
          <div className="toast" role="status">
            {saved}
          </div>
        )}
        {undo && <UndoToast message={undo.message} hint={undo.hint} onUndo={undoLast} />}
        {notice && (
          <div className="toast" role="alert">
            {notice}
          </div>
        )}
      </div>

      {shown && openIndex >= 0 && (
        <MemoSheet
          key={shown[openIndex].id}
          memo={shown[openIndex]}
          canUp={openIndex > 0}
          canDown={openIndex < shown.length - 1}
          now={now}
          onClose={() => setOpenId(null)}
          onLeave={leave}
          onUpdated={onUpdated}
          onUnauthorized={toLogin}
          onFailed={() => showNotice(copy.editFailed)}
        />
      )}

      <Composer onSaved={onSaved} onQueued={onQueued} onUnauthorized={toLogin} disabled={leaving} />
    </main>
  );
}
