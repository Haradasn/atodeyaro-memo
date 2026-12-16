"use client";

import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { copy } from "@/copy/ja";
import { isLoggingOut } from "@/home/logoutState";
import { LogoutButton } from "@/home/Logout";
import { PullPage } from "@/home/PullPage";
import { enablePush, pushLastSuccess, pushState, sendTestPush, type PushState } from "@/notify/client";
import { prefetchRegisterOptions, preloadPasskeyLib, refreshRegisterOptions, registerPasskey } from "@/passkeys/client";
import { usePasskeySupport } from "@/passkeys/support";
import { readSettingsCache, writeSettingsCache, type SettingsData } from "./cache";
import { dateTimeLabel, dayLabel, roundToQuarter, timeLabel } from "./format";
import type { PasskeyDTO, SettingsDTO } from "./repo";

const CAPS = [2, 3, 4, 5] as const;
const TIME_SAVE_MS = 700; // a time picker fires on every wheel step: save once it rests
const TOAST_MS = 2500;

type TimeKey = "morningTime" | "nightTime";
type Exporting = "idle" | "busy" | "ready";

/** Chevron + label + value: the same row as the memo sheet's property card. */
function Head(props: { className?: string; label: React.ReactNode; value?: React.ReactNode; empty?: boolean; open: boolean; controls: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" className={props.className ? `prop-head ${props.className}` : "prop-head"} aria-expanded={props.open} aria-controls={props.controls} disabled={props.disabled} onClick={props.onClick}>
      <span className="prop-label">{props.label}</span>
      {props.value !== undefined && (
        <span className="prop-value" data-empty={props.empty || undefined}>
          {props.value}
        </span>
      )}
      <span className="prop-chevron" aria-hidden="true">
        ›
      </span>
    </button>
  );
}

function filenameOf(res: Response): string {
  return /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "atodeyaro-memo.json";
}

function download(file: File) {
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function SettingsShell() {
  const [ready, setReady] = useState(false);
  const [data, setData] = useState<SettingsData | null>(null); // what the server last said (or the device copy)
  const [settings, setSettings] = useState<SettingsDTO | null>(null); // what is on screen: the server's answer plus changes still being saved
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [draft, setDraft] = useState<Partial<Record<TimeKey, string>>>({});
  const [push, setPush] = useState<PushState | null>(null);
  const [lastPush, setLastPush] = useState<string | null | undefined>(undefined);
  const [enabling, setEnabling] = useState(false);
  const [testing, setTesting] = useState(false);
  const [registering, setRegistering] = useState(false);
  const [ask, setAsk] = useState<PasskeyDTO | null>(null); // the passkey whose deletion is being confirmed
  const [exporting, setExporting] = useState<Exporting>("idle");
  const [saved, setSaved] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const passkeys = usePasskeySupport();

  const server = useRef<SettingsData | null>(null); // the last confirmed copy (what the device cache holds)
  const inflight = useRef(0); // PATCHes not yet answered
  const changes = useRef(0); // counts saves and deletions: an answer read before one is out of date
  const queue = useRef<Promise<void>>(Promise.resolve()); // PATCHes go one after another
  const settingsRef = useRef<SettingsDTO | null>(null);
  const timers = useRef<Partial<Record<TimeKey, ReturnType<typeof setTimeout>>>>({});
  const waiting = useRef<Partial<Record<TimeKey, string>>>({}); // typed times not yet saved
  const commitRef = useRef<(key: TimeKey, raw: string, picking?: boolean) => void>(() => {});
  const file = useRef<File | null>(null);
  const savedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const noticeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const dialog = useRef<HTMLDialogElement>(null);
  const deleteBtn = useRef<HTMLButtonElement>(null);
  const registerBtn = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);

  const toLogin = useCallback(() => window.location.replace("/login"), []);
  const flash = useCallback((text: string) => {
    setSaved(text);
    clearTimeout(savedTimer.current);
    savedTimer.current = setTimeout(() => setSaved(null), TOAST_MS);
  }, []);
  const showNotice = useCallback((text: string) => {
    setNotice(text);
    clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), TOAST_MS * 2);
  }, []);

  /** Takes a confirmed copy: shown, remembered on the device. Changes still being saved keep what is on screen. */
  const adopt = useCallback((next: SettingsData) => {
    server.current = next;
    setData(next);
    if (inflight.current === 0) setSettings(next.settings);
    writeSettingsCache(next);
  }, []);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  // 1. The device copy, before paint.
  useLayoutEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect */
    const cached = readSettingsCache();
    if (cached) {
      server.current = cached;
      setData(cached);
      setSettings(cached.settings);
    }
    setReady(true);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, []);

  const learnPush = useCallback(async () => {
    const st = await pushState();
    setPush((cur) => (st === "unknown" && cur ? cur : st));
    if (st !== "unknown") setLastPush(st === "on" ? await pushLastSuccess() : undefined);
  }, []);

  // 2. The server's answer; again when the device comes back online or the app returns to the foreground.
  const load = useCallback(async (): Promise<boolean> => {
    try {
      for (;;) {
        const before = changes.current;
        const res = await fetch("/api/settings");
        if (res.status === 401) {
          toLogin();
          return true;
        }
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as SettingsData;
        if (isLoggingOut()) return true;
        if (before !== changes.current) continue; // something was changed meanwhile: this answer may predate it
        setFailed(false);
        adopt(body);
        return true;
      }
    } catch {
      if (!server.current) setFailed(true); // with a copy on screen, being offline is normal
      return false;
    }
  }, [adopt, toLogin]);

  useEffect(() => {
    if (!ready) return;
    const again = () => {
      if (isLoggingOut()) return;
      void load();
      void learnPush();
    };
    const onVisible = () => document.visibilityState === "visible" && again();
    void load(); // eslint-disable-line react-hooks/set-state-in-effect
    void learnPush();
    window.addEventListener("online", again);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("online", again);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [ready, load, learnPush]);

  useEffect(() => {
    if (!passkeys) return;
    preloadPasskeyLib();
    void prefetchRegisterOptions(); // ready before 「Face IDを登録」 is tapped
  }, [passkeys]);

  // 3. Saving: optimistic, one request at a time; a failure puts the confirmed value back.
  function save(patch: Partial<SettingsDTO>) {
    setSettings((s) => s && { ...s, ...patch });
    inflight.current++;
    changes.current++;
    queue.current = queue.current.then(async () => {
      let ok = false;
      let status = 0;
      try {
        const res = await fetch("/api/settings", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(patch), keepalive: true });
        status = res.status;
        if (res.ok && server.current) {
          const body = (await res.json()) as { settings: SettingsDTO };
          server.current = { ...server.current, settings: body.settings };
          writeSettingsCache(server.current);
          ok = true;
        }
      } catch {
        /* offline: handled below */
      }
      inflight.current--;
      changes.current++;
      if (status === 401) return toLogin();
      const confirmed = server.current?.settings;
      if (!confirmed) return;
      if (!ok) {
        const back = Object.fromEntries(Object.keys(patch).map((k) => [k, confirmed[k as keyof SettingsDTO]]));
        setSettings((s) => s && { ...s, ...back });
        setDraft({}); // the input shows the value that is really set
        showNotice(status === 400 ? copy.settingsSameTime : copy.editFailed);
      }
      if (inflight.current === 0) setSettings(confirmed);
    });
  }

  /** `picking`: the picker may still be open, so the input keeps what was chosen instead of jumping to the rounded time. */
  function commitTime(key: TimeKey, raw: string, picking = false) {
    clearTimeout(timers.current[key]);
    delete waiting.current[key];
    if (!picking) setDraft((d) => ({ ...d, [key]: undefined }));
    const cur = settingsRef.current;
    const rounded = roundToQuarter(raw);
    if (!cur || !rounded || rounded === cur[key]) return;
    if (rounded === cur[key === "morningTime" ? "nightTime" : "morningTime"]) {
      setDraft((d) => ({ ...d, [key]: undefined }));
      return showNotice(copy.settingsSameTime);
    }
    save({ [key]: rounded });
  }
  useEffect(() => {
    commitRef.current = commitTime; // timers and the unmount cleanup call the newest closure
  });

  function typeTime(key: TimeKey, raw: string) {
    setDraft((d) => ({ ...d, [key]: raw }));
    waiting.current[key] = raw;
    clearTimeout(timers.current[key]);
    timers.current[key] = setTimeout(() => commitRef.current(key, raw, true), TIME_SAVE_MS);
  }

  // Leaving the page, or the app going to the background (iOS may end it there), with a time still typed:
  // save it rather than lose it.
  useEffect(() => {
    const pendingTimes = waiting.current;
    const commitAll = () => {
      for (const key of ["morningTime", "nightTime"] as const) {
        if (pendingTimes[key] !== undefined) commitRef.current(key, pendingTimes[key]!);
      }
    };
    const onHidden = () => document.visibilityState === "hidden" && commitAll();
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      commitAll();
      clearTimeout(savedTimer.current);
      clearTimeout(noticeTimer.current);
    };
  }, []);

  // 4. Notifications. The permission prompt must come straight from the tap: nothing is awaited before enablePush.
  async function turnOn() {
    setEnabling(true);
    const r = await enablePush();
    setEnabling(false);
    if (r === "on") {
      setPush("on");
      flash(copy.notifyEnabled);
      void learnPush();
    } else if (r === "denied") {
      setPush("denied");
      showNotice(copy.notifyDenied);
    } else showNotice(copy.notifyFailed);
  }

  async function testPush() {
    setTesting(true);
    const n = await sendTestPush();
    setTesting(false);
    if (n === null) showNotice(copy.actionFailed);
    else if (n === 0) {
      setPush("off");
      showNotice(copy.notifyTestNone);
    } else {
      flash(copy.notifyTestSent);
      setLastPush(await pushLastSuccess());
    }
  }

  // 5. Passkeys.
  async function registerFaceId() {
    setRegistering(true);
    const r = await registerPasskey();
    setRegistering(false);
    if (r === "ok") {
      flash(copy.passkeyRegistered);
      void load();
    } else if (r === "retry") showNotice(copy.passkeyRetry);
    else if (r === "failed") showNotice(copy.passkeyRegisterFailed);
  }

  useEffect(() => {
    const d = dialog.current;
    if (ask && d && !d.open) d.showModal();
  }, [ask]);
  useEffect(() => {
    if (!ask && refocus.current) {
      refocus.current = false;
      deleteBtn.current?.focus();
    }
  }, [ask]);

  async function deletePasskey(p: PasskeyDTO) {
    setAsk(null);
    try {
      const res = await fetch(`/api/passkeys/${encodeURIComponent(p.id)}`, { method: "DELETE" });
      if (res.status === 401) return toLogin();
      if (!res.ok && res.status !== 404) throw new Error(String(res.status)); // 404: already gone
    } catch {
      return showNotice(copy.actionFailed);
    }
    changes.current++;
    void refreshRegisterOptions();
    setOpen(null);
    registerBtn.current?.focus(); // the row that had the focus is gone
    if (server.current) adopt({ ...server.current, passkeys: server.current.passkeys.filter((k) => k.id !== p.id) });
    flash(copy.passkeyDeleted);
  }

  // 6. Export. navigator.share needs a user activation, and fetching first can use it up (iOS home-screen app):
  //    when it refuses after the file is ready, the finished file is offered behind a second tap.
  async function handOver(f: File, secondTap: boolean) {
    if (typeof navigator.share === "function" && navigator.canShare?.({ files: [f] })) {
      try {
        await navigator.share({ files: [f] });
        file.current = null;
        setExporting("idle");
        return;
      } catch (e) {
        const name = e instanceof Error ? e.name : "";
        if (name === "AbortError") {
          file.current = null;
          setExporting("idle");
          return; // the person closed the sheet: not a failure
        }
        if (name === "NotAllowedError" && !secondTap) {
          file.current = f;
          setExporting("ready");
          return;
        }
        // anything else, or a second refusal: fall through to a plain download
      }
    }
    file.current = null;
    download(f);
    setExporting("idle");
  }

  async function exportData() {
    if (exporting === "ready" && file.current) return void handOver(file.current, true); // straight from the tap
    setExporting("busy");
    let f: File;
    try {
      const res = await fetch("/api/export");
      if (res.status === 401) return toLogin();
      if (!res.ok) throw new Error(String(res.status));
      f = new File([await res.blob()], filenameOf(res), { type: "application/json" });
    } catch {
      setExporting("idle");
      return showNotice(copy.exportFailed);
    }
    await handOver(f, false);
  }

  // ---- render ----
  const toggle = (key: string) => {
    setDraft({}); // a picker that closes without a blur must not leave its value behind
    setOpen((o) => (o === key ? null : key));
  };
  const timeRow = (key: TimeKey, label: string, aria: string) => {
    const id = `set-${key}`;
    return (
      <div className="prop-row">
        <Head label={label} value={timeLabel(settings![key])} open={open === key} controls={id} onClick={() => toggle(key)} />
        {open === key && (
          <div className="prop-body" id={id}>
            <input
              type="time"
              step={900}
              className="prop-date"
              aria-label={aria}
              value={draft[key] ?? settings![key]}
              onChange={(e) => typeTime(key, e.target.value)}
              onBlur={(e) => commitTime(key, e.target.value)}
            />
            <p className="set-note">{copy.timeStep}</p>
          </div>
        )}
      </div>
    );
  };

  const pushRow = () => {
    if (push === null) return <div className="set-state" aria-hidden="true" />;
    const text =
      push === "on" ? copy.notifyStateOn
      : push === "off" ? copy.notifyStateOff
      : push === "denied" ? copy.notifyDenied
      : push === "install" ? copy.notifyInstall
      : push === "unconfigured" ? copy.notifyUnconfigured
      : push === "unknown" ? copy.notifyStateUnknown
      : copy.notifyUnsupported;
    const sub = push === "on" && lastPush !== undefined ? (lastPush ? copy.notifyLast(dateTimeLabel(lastPush)) : copy.notifyNever) : null;
    return (
      <div className="set-state">
        <div className="set-state-text">
          <p>{text}</p>
          {sub && <p className="set-note">{sub}</p>}
        </div>
        {push === "on" && (
          <button type="button" className="prop-text-btn" disabled={testing} onClick={() => void testPush()}>
            {copy.notifyTest}
          </button>
        )}
        {push === "off" && (
          <button type="button" className="prop-text-btn" disabled={enabling} onClick={() => void turnOn()}>
            {copy.notifyTurnOn}
          </button>
        )}
      </div>
    );
  };

  const exportLabel = exporting === "ready" ? copy.exportReady : exporting === "busy" ? copy.exportBusy : copy.exportData;

  return (
    <main className="history settings">
      <PullPage refresh={load}>
        <header className="history-head">
          <Link href="/" prefetch={false} className="history-back" aria-label={copy.settingsBack}>
            <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
              <path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </Link>
          <h1>{copy.settings}</h1>
        </header>

        {!settings && !failed && (
          <div data-testid="settings-skeleton" aria-hidden="true">
            <div className="prop-card">
              {[0, 1, 2].map((i) => (
                <div key={i} className="set-skel">
                  <span />
                </div>
              ))}
            </div>
          </div>
        )}
        {!settings && failed && (
          <p className="hmore-wrap">
            <button type="button" className="hmore" onClick={() => void load()}>
              {copy.settingsLoadFailed}
            </button>
          </p>
        )}

        {settings && data && (
          <>
            <section aria-labelledby="set-notify">
              <h2 id="set-notify" className="set-h">
                {copy.settingsNotify}
              </h2>
              <div className="prop-card">
                <div className="prop-row">{pushRow()}</div>
                {timeRow("morningTime", copy.morning, copy.morningTime)}
                {timeRow("nightTime", copy.night, copy.nightTime)}
                <div className="prop-row">
                  <Head label={copy.dailyCap} value={copy.dailyCapTimes(settings.dailyCap)} open={open === "cap"} controls="set-cap" onClick={() => toggle("cap")} />
                  {open === "cap" && (
                    <div className="prop-body" id="set-cap">
                      <div className="prop-chips" role="group" aria-label={copy.dailyCap}>
                        {CAPS.map((n) => (
                          <button
                            key={n}
                            type="button"
                            className="sheet-chip"
                            aria-pressed={settings.dailyCap === n}
                            onClick={() => (settings.dailyCap === n ? setOpen(null) : (setOpen(null), save({ dailyCap: n })))}
                          >
                            {copy.dailyCapTimes(n)}
                          </button>
                        ))}
                      </div>
                      <p className="set-note">{copy.dailyCapNote}</p>
                    </div>
                  )}
                </div>
              </div>
            </section>

            <section aria-labelledby="set-login">
              <h2 id="set-login" className="set-h">
                {copy.settingsLogin}
              </h2>
              <div className="prop-card">
                {data.passkeys.length === 0 && (
                  <div className="prop-row">
                    <p className="set-state set-empty">{copy.passkeyNone}</p>
                  </div>
                )}
                {data.passkeys.map((p) => {
                  const key = `pk:${p.id}`;
                  return (
                    <div className="prop-row" key={p.id}>
                      <Head
                        className="set-key"
                        label={
                          <>
                            <span className="set-key-name">{copy.passkeyCreated(dayLabel(p.createdAt))}</span>
                            <span className="set-key-meta">{copy.passkeyLastUsed(p.lastUsedAt ? dayLabel(p.lastUsedAt) : null)}</span>
                          </>
                        }
                        open={open === key}
                        controls={`set-${key}`}
                        onClick={() => toggle(key)}
                      />
                      {open === key && (
                        <div className="prop-body" id={`set-${key}`}>
                          <button type="button" ref={deleteBtn} className="prop-text-btn" onClick={() => setAsk(p)}>
                            {copy.passkeyDelete}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
                {passkeys && (
                  <div className="prop-row">
                    <button type="button" ref={registerBtn} className="prop-head set-action" disabled={registering} onClick={() => void registerFaceId()}>
                      <span className="prop-label set-action-label">{copy.passkeyRegister}</span>
                    </button>
                  </div>
                )}
              </div>
            </section>

            <section aria-labelledby="set-data">
              <h2 id="set-data" className="set-h">
                {copy.settingsData}
              </h2>
              <div className="prop-card">
                <div className="prop-row">
                  <div className="prop-head set-static">
                    <span className="prop-label">{copy.shortcut}</span>
                    <span className="prop-value" data-empty={!data.shortcutLastAt || undefined}>
                      {data.shortcutLastAt ? copy.shortcutLast(dateTimeLabel(data.shortcutLastAt)) : copy.shortcutNever}
                    </span>
                  </div>
                </div>
                <div className="prop-row">
                  <button type="button" className="prop-head set-action" disabled={exporting === "busy"} onClick={() => void exportData()}>
                    <span className="prop-label set-action-label">{exportLabel}</span>
                  </button>
                </div>
              </div>
            </section>
          </>
        )}

        {/* Always there, even when nothing could be read: being offline with unsent changes is when it matters. */}
        <LogoutButton className="set-logout" onFailed={() => showNotice(copy.logoutFailed)} />
      </PullPage>

      {ask && (
        <dialog
          ref={dialog}
          className="dialog"
          role="alertdialog"
          aria-labelledby="set-delete-ask"
          onCancel={(e) => {
            e.preventDefault();
            refocus.current = true;
            setAsk(null);
          }}
        >
          <p id="set-delete-ask" className="dialog-text">
            {copy.passkeyDeleteAsk(dayLabel(ask.createdAt))}
          </p>
          <div className="dialog-actions">
            <button
              type="button"
              className="dialog-btn"
              autoFocus
              onClick={() => {
                refocus.current = true;
                setAsk(null);
              }}
            >
              {copy.passkeyDeleteNo}
            </button>
            <button type="button" className="dialog-btn dialog-btn-danger" onClick={() => void deletePasskey(ask)}>
              {copy.passkeyDeleteYes}
            </button>
          </div>
        </dialog>
      )}

      <div className="toasts toasts-history">
        {saved && (
          <div className="toast" role="status">
            {saved}
          </div>
        )}
        {notice && (
          <div className="toast" role="alert">
            {notice}
          </div>
        )}
      </div>
    </main>
  );
}
