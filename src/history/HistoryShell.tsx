"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { copy, reasonCopy } from "@/copy/ja";
import { UndoToast } from "@/home/UndoToast";
import { enqueue, flush, pending, type OutboxOp } from "@/home/outbox";
import { PERMANENT, requestOp } from "@/home/sendStatus";
import { PullIndicator } from "@/home/PullIndicator";
import { usePullToRefresh } from "@/home/usePullToRefresh";
import { readHistoryCache, writeHistoryCache, type HistoryPage } from "./cache";
import {
  byClosedDesc,
  dayKey,
  dayLabel,
  daysBetween,
  memoAtLabel,
  statsWithout,
} from "./format";
import type { HistoryItem, HistoryKind, WeekStats } from "./repo";

const PAGE = 50;
const SEARCH_MS = 300;
const UNDO_MS = 5000;
const FOLD_MS = 150;
const KINDS: HistoryKind[] = ["all", "done", "dropped"];

type Undo = { item: HistoryItem; prevStats: WeekStats | null };

/** Rows whose newest unsent change is "back to open" are not finished any more, whatever the server list says. */
function withoutRestored(items: HistoryItem[]): HistoryItem[] {
  const last = new Map<string, string>();
  for (const op of pending())
    if (op.kind === "status") last.set(op.id, op.status);
  return items.filter((i) => last.get(i.id) !== "open");
}

const urlFor = (kind: HistoryKind, q: string) => {
  const p = new URLSearchParams();
  if (q) p.set("q", q);
  if (kind !== "all") p.set("kind", kind);
  const s = p.toString();
  return s ? `/history?${s}` : "/history";
};

function SearchIcon() {
  return (
    <svg
      className="hsearch-icon"
      viewBox="0 0 20 20"
      width="18"
      height="18"
      aria-hidden="true"
    >
      <circle
        cx="8.5"
        cy="8.5"
        r="5.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
      />
      <path
        d="M13 13l4 4"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

function RowMark({ status }: { status: "done" | "dropped" }) {
  return status === "done" ? (
    <svg
      className="hrow-mark hrow-mark-done"
      viewBox="0 0 22 22"
      width="22"
      height="22"
      aria-hidden="true"
    >
      <circle cx="11" cy="11" r="11" fill="currentColor" />
      <path
        d="M6.2 11.4l3.3 3.2 6.3-6.6"
        fill="none"
        stroke="var(--bg)"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  ) : (
    <svg
      className="hrow-mark hrow-mark-dropped"
      viewBox="0 0 22 22"
      width="22"
      height="22"
      aria-hidden="true"
    >
      <circle
        cx="11"
        cy="11"
        r="9.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      />
      <path
        d="M7 11h8"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}

function Summary({ stats, empty }: { stats: WeekStats; empty: boolean }) {
  const { done, dropped, lastWeekDone, byCategory, medianDaysToDone } = stats;
  const compare =
    lastWeekDone <= 0
      ? null
      : done > lastWeekDone
        ? copy.historyMoreThanLast(done - lastWeekDone)
        : done === lastWeekDone
          ? copy.historySameAsLast
          : copy.historyLastWeek(lastWeekDone);
  return (
    <section
      className="hstats"
      data-testid="week-stats"
      aria-label={copy.historyThisWeek}
    >
      {done > 0 ? (
        <>
          <p className="hstats-main">
            <span>{copy.historyThisWeek}</span>{" "}
            <span className="hstats-num">{done}</span>
            <span>{copy.historyDoneSuffix}</span>
          </p>
          {compare && <p className="hstats-line">{compare}</p>}
          {byCategory.length > 0 && (
            <p className="hstats-line">
              {byCategory
                .map((c) => `${c.name}${c.done}`)
                .join(reasonCopy.join)}
            </p>
          )}
          {medianDaysToDone !== null && (
            <p className="hstats-line">
              {copy.historyTypical}{" "}
              {medianDaysToDone < 1
                ? copy.historyTypicalSameDay
                : copy.historyTypicalDays(Math.round(medianDaysToDone))}
            </p>
          )}
        </>
      ) : empty && dropped === 0 && lastWeekDone === 0 ? (
        <div className="hstats-first">
          <svg viewBox="0 0 40 40" width="40" height="40" aria-hidden="true">
            <circle
              cx="20"
              cy="20"
              r="17"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
            />
          </svg>
          <p>{copy.historyFirst}</p>
        </div>
      ) : (
        <>
          <p className="hstats-main hstats-quiet">{copy.historyNotYet}</p>
          {lastWeekDone > 0 && (
            <p className="hstats-line">{copy.historyLastWeek(lastWeekDone)}</p>
          )}
        </>
      )}
      {dropped > 0 && (
        <p className="hstats-line">{copy.historyDecided(dropped)}</p>
      )}
    </section>
  );
}

export function HistoryShell() {
  const [kind, setKind] = useState<HistoryKind>("all");
  const [text, setText] = useState(""); // what is typed
  const [query, setQuery] = useState(""); // what is searched
  const [ready, setReady] = useState(false); // URL and device copy read
  const [items, setItems] = useState<HistoryItem[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [stats, setStats] = useState<WeekStats | null>(null);
  const [failed, setFailed] = useState(false); // the first page could not be read and nothing is on screen
  const [moreFailed, setMoreFailed] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [folding, setFolding] = useState<ReadonlySet<string>>(new Set());
  const [undo, setUndo] = useState<Undo | null>(null);
  const [now, setNow] = useState(() => new Date(0));

  const composing = useRef(false);
  const searchTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const undoTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const foldTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const pageCtl = useRef<AbortController | null>(null);
  const flushing = useRef<Promise<void> | null>(null);
  const flushAgain = useRef(false);
  const itemsRef = useRef<HistoryItem[] | null>(null);
  const statsRef = useRef<WeekStats | null>(null);
  const firstCursor = useRef<string | null>(null); // the cursor that follows the first page (what the device copy needs)
  const searchInput = useRef<HTMLInputElement>(null);
  const refresh = useRef<() => Promise<boolean>>(async () => true); // resolves false when the list could not be read
  const loadMore = useRef<() => void>(() => {});
  const sendQueueRef = useRef<() => void>(() => {});
  const loadedKey = useRef<string | null>(null);
  const [loaded, setLoaded] = useState<string | null>(null); // which search/filter the rows on screen belong to
  const sentinel = useRef<HTMLDivElement>(null);
  const cursorRef = useRef<string | null>(null);
  const keyRef = useRef({ kind, query });
  const pulled = usePullToRefresh(() => refresh.current());

  useEffect(() => {
    itemsRef.current = items;
    statsRef.current = stats;
  }, [items, stats]);

  const toLogin = useCallback(() => window.location.replace("/login"), []);

  // 1. Read the URL and the device copy before paint.
  useLayoutEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect */
    const sp = new URLSearchParams(window.location.search);
    const k = sp.get("kind");
    const initialKind = KINDS.find((x) => x === k) ?? "all";
    const initialQ = (sp.get("q") ?? "").trim();
    setKind(initialKind);
    setText(initialQ);
    setQuery(initialQ);
    setNow(new Date());
    if (initialKind === "all" && !initialQ) {
      const cached = readHistoryCache();
      if (cached) {
        setItems(withoutRestored(cached.items));
        setNextCursor(cached.nextCursor);
        firstCursor.current = cached.nextCursor;
        setStats(cached.stats);
        loadedKey.current = "all|";
        setLoaded("all|");
      }
    }
    setReady(true);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, []);

  // 2. Keep the URL in step with the search and the filter.
  useEffect(() => {
    keyRef.current = { kind, query };
    if (ready)
      window.history.replaceState(
        window.history.state,
        "",
        urlFor(kind, query),
      );
  }, [ready, kind, query]);

  // 3. Send unsent changes, then read the first page; again when the search or filter changes, the device comes
  //    back online, or the app returns to the foreground.
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;

    // Every kind of queued op is sent (this screen may find memos written on the home screen waiting in the queue).
    async function send(op: OutboxOp): Promise<boolean> {
      const res = await requestOp(op);
      if (res.status === 401) {
        toLogin();
        return false;
      }
      return res.ok || PERMANENT.has(res.status);
    }
    // One flush at a time; anything queued while it runs is sent by another round before it ends.
    const sendQueue = (): Promise<void> => {
      if (flushing.current) {
        flushAgain.current = true;
        return flushing.current;
      }
      const round = (async () => {
        do {
          flushAgain.current = false;
          await flush(send);
        } while (flushAgain.current);
      })().finally(() => (flushing.current = null));
      flushing.current = round;
      return round;
    };

    // The newest read: one that is aborted because a newer one began hands its caller that newer read's outcome.
    let newest: Promise<boolean> = Promise.resolve(true);
    const gone = () => (cancelled ? true : newest);
    function run(): Promise<boolean> {
      newest = read();
      return newest;
    }

    async function read(): Promise<boolean> {
      pageCtl.current?.abort();
      const ctl = new AbortController();
      pageCtl.current = ctl;
      const { kind: k, query: q } = keyRef.current;
      const key = `${k}|${q}`;
      const sameKey = loadedKey.current === key;
      if (!sameKey) {
        setNextCursor(null); // the old rows (if any) stay, dimmed, until the answer; they cannot be paged on
        cursorRef.current = null;
      }
      setLoadingMore(false);
      setFailed(false);
      setMoreFailed(false);
      await sendQueue();
      if (cancelled || ctl.signal.aborted) return gone();
      try {
        const p = new URLSearchParams({ kind: k, limit: String(PAGE) });
        if (q) p.set("q", q);
        const res = await fetch(`/api/history?${p}`, { signal: ctl.signal });
        if (res.status === 401) {
          toLogin();
          return true;
        }
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as {
          items: HistoryItem[];
          nextCursor: string | null;
          stats?: WeekStats;
        };
        if (cancelled || ctl.signal.aborted) return gone();
        const fresh = withoutRestored(body.items);
        let merged = fresh;
        let cursor = body.nextCursor;
        const cur = itemsRef.current;
        const last = body.items[body.items.length - 1];
        if (sameKey && cur && last) {
          // Replace the first-page window; the older pages already read stay where they are.
          const have = new Set(body.items.map((i) => i.id));
          const older = cur.filter(
            (i) => !have.has(i.id) && byClosedDesc(last, i) < 0,
          );
          if (older.length > 0 && cursorRef.current) {
            merged = [...fresh, ...older];
            cursor = cursorRef.current;
          }
        }
        loadedKey.current = key;
        setLoaded(key);
        setItems(merged);
        setNextCursor(cursor);
        setNow(new Date());
        if (body.stats) setStats(body.stats);
        if (k === "all" && !q && body.stats) {
          firstCursor.current = body.nextCursor;
          writeHistoryCache({
            items: body.items,
            nextCursor: body.nextCursor,
            stats: body.stats,
          });
        }
        return true;
      } catch {
        if (cancelled || ctl.signal.aborted) return gone();
        // Offline with the right rows on screen is normal; with nothing (or the wrong rows), say so.
        if (!itemsRef.current || !sameKey) setFailed(true);
        return false;
      }
    }

    async function more() {
      const cursor = cursorRef.current;
      const ctl = pageCtl.current;
      if (!cursor || !ctl || ctl.signal.aborted) return;
      const { kind: k, query: q } = keyRef.current;
      setLoadingMore(true);
      setMoreFailed(false);
      try {
        const p = new URLSearchParams({ kind: k, limit: String(PAGE), cursor });
        if (q) p.set("q", q);
        const res = await fetch(`/api/history?${p}`, { signal: ctl.signal });
        if (res.status === 401) return toLogin();
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as {
          items: HistoryItem[];
          nextCursor: string | null;
        };
        if (cancelled || ctl.signal.aborted) return;
        setItems((cur) => {
          const have = new Set((cur ?? []).map((i) => i.id));
          return [
            ...(cur ?? []),
            ...withoutRestored(body.items).filter((i) => !have.has(i.id)),
          ];
        });
        setNextCursor(body.nextCursor);
      } catch {
        if (!cancelled && !ctl.signal.aborted) setMoreFailed(true);
      } finally {
        if (!cancelled && !ctl.signal.aborted) setLoadingMore(false);
      }
    }

    refresh.current = run;
    loadMore.current = () => void more();
    sendQueueRef.current = () => void sendQueue();
    const onOnline = () => void run();
    const onVisible = () => {
      if (document.visibilityState === "visible") void run();
    };
    void run();
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      pageCtl.current?.abort();
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [ready, kind, query, toLogin]);

  // 4. Read the next page a little before the end of the list is reached.
  useEffect(() => {
    cursorRef.current = nextCursor;
    const el = sentinel.current;
    if (
      !el ||
      !nextCursor ||
      loadingMore ||
      moreFailed ||
      typeof IntersectionObserver === "undefined"
    )
      return;
    const io = new IntersectionObserver(
      (entries) => entries.some((e) => e.isIntersecting) && loadMore.current(),
      {
        rootMargin: "600px 0px",
      },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [nextCursor, loadingMore, moreFailed, items?.length]);

  useEffect(
    () => () => {
      clearTimeout(searchTimer.current);
      clearTimeout(undoTimer.current);
      foldTimers.current.forEach((t) => clearTimeout(t));
    },
    [],
  );

  function commitSearch(value: string, immediately = false) {
    clearTimeout(searchTimer.current);
    const next = value.trim();
    if (immediately) setQuery(next);
    else searchTimer.current = setTimeout(() => setQuery(next), SEARCH_MS);
  }

  function chooseKind(k: HistoryKind) {
    setKind(k);
    setOpenId(null);
  }

  /** Keeps the device copy in step with a change made on screen (only while it still describes the first page). */
  function persist(
    nextItems: HistoryItem[] | null,
    nextStats: WeekStats | null,
  ) {
    if (
      loaded !== "all|" ||
      !nextItems ||
      !nextStats ||
      cursorRef.current !== firstCursor.current
    )
      return;
    const page: HistoryPage = {
      items: nextItems.slice(0, PAGE),
      nextCursor: firstCursor.current,
      stats: nextStats,
    };
    writeHistoryCache(page);
  }

  function restore(item: HistoryItem) {
    if (foldTimers.current.has(item.id)) return; // a second tap on the folding row
    enqueue({ kind: "status", id: item.id, status: "open" });
    sendQueueRef.current();
    const prevStats = stats;
    const nextStats = stats ? statsWithout(stats, item) : null;
    if (nextStats) setStats(nextStats);
    persist(items && items.filter((i) => i.id !== item.id), nextStats ?? stats);
    setOpenId(null);
    const fold = () => {
      foldTimers.current.delete(item.id);
      setFolding((cur) => {
        const next = new Set(cur);
        next.delete(item.id);
        return next;
      });
      setItems((cur) => cur && cur.filter((i) => i.id !== item.id));
    };
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) fold();
    else {
      setFolding((cur) => new Set(cur).add(item.id));
      foldTimers.current.set(item.id, setTimeout(fold, FOLD_MS));
    }
    setUndo({ item, prevStats });
    clearTimeout(undoTimer.current);
    undoTimer.current = setTimeout(() => setUndo(null), UNDO_MS);
  }

  function undoRestore() {
    if (!undo) return;
    const { item, prevStats } = undo;
    clearTimeout(undoTimer.current);
    setUndo(null);
    // Still folding: just unfold. Otherwise put it back among its day's rows.
    clearTimeout(foldTimers.current.get(item.id));
    foldTimers.current.delete(item.id);
    setFolding((cur) => {
      const next = new Set(cur);
      next.delete(item.id);
      return next;
    });
    const back = (items ?? []).some((i) => i.id === item.id)
      ? (items ?? [])
      : [...(items ?? []), item].sort(byClosedDesc);
    setItems(back);
    setStats(prevStats);
    persist(back, prevStats);
    enqueue({
      kind: "status",
      id: item.id,
      status: item.status,
      closedAt: item.closedAt,
    });
    void refresh.current(); // sends the queue, then reads the list again: no read that began earlier can leave it out
  }

  const groups: { key: string; label: string; items: HistoryItem[] }[] = [];
  for (const item of items ?? []) {
    const key = dayKey(item.closedAt);
    const last = groups[groups.length - 1];
    if (last?.key === key) last.items.push(item);
    else
      groups.push({
        key,
        label: dayLabel(item.closedAt, now, {
          today: copy.historyToday,
          yesterday: copy.historyYesterday,
        }),
        items: [item],
      });
  }
  const searching = query !== "";
  const settled = items !== null && loaded === `${kind}|${query}`;
  const busy = items !== null && !settled && !failed; // the previous rows stay, dimmed, until the answer

  return (
    <main className="history">
      <PullIndicator {...pulled} />
      <header className="history-head">
        <Link
          href="/"
          prefetch={false}
          className="history-back"
          aria-label={copy.historyBack}
        >
          <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
            <path
              d="M15 5l-7 7 7 7"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </Link>
        <h1>{copy.history}</h1>
      </header>

      {!searching && stats && (
        <Summary
          stats={stats}
          empty={items?.length === 0 && !nextCursor && kind === "all"}
        />
      )}

      <div className="hsearch">
        <SearchIcon />
        <input
          ref={searchInput}
          type="search"
          className="hsearch-input"
          role="searchbox"
          aria-label={copy.historySearch}
          placeholder={copy.historySearch}
          value={text}
          enterKeyHint="search"
          autoComplete="off"
          autoCapitalize="off"
          onChange={(e) => {
            setText(e.target.value);
            if (
              !composing.current &&
              !(e.nativeEvent as InputEvent).isComposing
            )
              commitSearch(e.target.value);
          }}
          onCompositionStart={() => {
            composing.current = true;
            clearTimeout(searchTimer.current);
          }}
          onCompositionEnd={(e) => {
            composing.current = false;
            commitSearch(e.currentTarget.value);
          }}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              !composing.current &&
              !e.nativeEvent.isComposing
            )
              commitSearch(e.currentTarget.value, true);
          }}
        />
        {text && (
          <button
            type="button"
            className="hsearch-clear"
            aria-label={copy.historySearchClear}
            onClick={() => {
              setText("");
              commitSearch("", true);
              searchInput.current?.focus();
            }}
          >
            <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
              <path
                d="M5 5l10 10M15 5L5 15"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              />
            </svg>
          </button>
        )}
      </div>

      <div className="view-switch" role="group" aria-label={copy.historyFilter}>
        {(
          [
            ["all", copy.historyAll],
            ["done", copy.historyDone],
            ["dropped", copy.historyDropped],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            aria-pressed={kind === k}
            onClick={() => chooseKind(k)}
          >
            {label}
          </button>
        ))}
      </div>

      {searching && settled && items && items.length > 0 && (
        <p className="hfound" role="status">
          {copy.historyFound(query, items.length, nextCursor !== null)}
        </p>
      )}

      {items === null && !failed && loaded === null && (
        <ul className="list" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <li key={i} className="hskel">
              <span className="hskel-dot" />
              <span className="hskel-bars">
                <span />
                <span />
              </span>
            </li>
          ))}
        </ul>
      )}

      {failed && (
        <p className="hmore-wrap">
          <button
            type="button"
            className="hmore"
            onClick={() => void refresh.current()}
          >
            {copy.historyLoadFailed}
          </button>
        </p>
      )}

      {settled &&
        items &&
        items.length === 0 &&
        (searching || kind !== "all") && (
          <p className="hnone">
            {searching ? copy.historyNone : copy.historyNoneYet}
          </p>
        )}

      <div className={busy ? "hlist hlist-busy" : "hlist"} aria-busy={busy}>
        {groups.map((g) => (
          <section key={g.key} className="hday" data-day={g.key}>
            <h2 className="hday-head">
              <span>{g.label}</span>
              <span>{copy.groupCount(g.items.length)}</span>
            </h2>
            <ul className="list">
              {g.items.map((item) => {
                const open = openId === item.id;
                const days = daysBetween(item.createdAt, item.closedAt);
                const meta = [
                  item.category,
                  item.status === "done"
                    ? copy.historyMetaDone(days)
                    : copy.historyMetaDropped,
                ]
                  .filter(Boolean)
                  .join(reasonCopy.join);
                return (
                  <li
                    key={item.id}
                    className={folding.has(item.id) ? "hrow hrow-fold" : "hrow"}
                    data-hrow
                    data-status={item.status}
                  >
                    <div className="hrow-inner">
                      <div className="hrow-line">
                        <button
                          type="button"
                          className="hrow-main"
                          aria-expanded={open}
                          onClick={() => setOpenId(open ? null : item.id)}
                        >
                          <RowMark status={item.status} />
                          <span className="hrow-text">
                            <span className="hrow-title">
                              {item.title ?? item.rawText}
                            </span>
                            <span className="hrow-meta">{meta}</span>
                          </span>
                        </button>
                        <button
                          type="button"
                          className="hrow-restore"
                          aria-label={copy.historyRestoreLabel(
                            item.title ?? item.rawText,
                          )}
                          onClick={() => restore(item)}
                        >
                          {copy.historyRestore}
                        </button>
                      </div>
                      {open && (
                        <div className="hrow-detail">
                          <p className="hrow-detail-h">{copy.sheetOriginal}</p>
                          <p className="hrow-detail-raw">{item.rawText}</p>
                          <p className="hrow-detail-h">{copy.sheetMemoAt}</p>
                          <p>{memoAtLabel(item.createdAt)}</p>
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>

      {settled && nextCursor && (
        <div ref={sentinel} className="hmore-wrap">
          {moreFailed ? (
            <button
              type="button"
              className="hmore"
              onClick={() => loadMore.current()}
            >
              {copy.historyLoadFailed}
            </button>
          ) : (
            <button
              type="button"
              className="hmore"
              disabled={loadingMore}
              onClick={() => loadMore.current()}
            >
              {copy.historyMore}
            </button>
          )}
        </div>
      )}
      {settled && !nextCursor && items && items.length > 0 && (
        <p className="hend">{copy.historyEnd}</p>
      )}

      <div className="toasts toasts-history">
        {undo && (
          <UndoToast message={copy.historyRestored} onUndo={undoRestore} />
        )}
      </div>
    </main>
  );
}
