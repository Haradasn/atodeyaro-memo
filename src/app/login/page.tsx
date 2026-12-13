"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { copy } from "@/copy/ja";
import { retryAfterSeconds } from "@/lib/retry-after";
import { cancelPasskeyPrompt, loginCeremonyActive, loginOptionsStale, loginWithPasskey, preloadPasskeyLib, prefetchLoginOptions } from "@/passkeys/client";
import { readPasskeyFlag, subscribePasskeyFlag } from "@/passkeys/flag";
import { OFFER_FLAG, usePasskeySupport } from "@/passkeys/support";

const UNLOCK_KEY = "atodeyaro:login-unlock";
const DRAW_MS = 350;
const MAX_WAIT_MS = 300_000;
const PASSKEY_TIMEOUT_MS = 60_000; // a ceremony that never settles must not hold the screen

function reducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function readUnlock(): number {
  try {
    return Math.min(Number(sessionStorage.getItem(UNLOCK_KEY)) || 0, Date.now() + MAX_WAIT_MS);
  } catch {
    return 0;
  }
}

function writeUnlock(at: number | null) {
  try {
    if (at === null) sessionStorage.removeItem(UNLOCK_KEY);
    else sessionStorage.setItem(UNLOCK_KEY, String(at));
  } catch {
    /* sessionStorage can be unavailable; the countdown then just doesn't survive a reload */
  }
}

export default function LoginPage() {
  const [password, setPassword] = useState("");
  const [shown, setShown] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [wrong, setWrong] = useState(false);
  const [busy, setBusy] = useState(false);
  const [success, setSuccess] = useState(false);
  const [unlockAt, setUnlockAt] = useState(0);
  const [now, setNow] = useState(0);
  const [open, setOpen] = useState(false); // the password form was unfolded by hand
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [epoch, setEpoch] = useState(0); // bumped when the sign-in options were renewed: the autofill ceremony restarts on them
  const supported = usePasskeySupport();
  const hasPasskey = useSyncExternalStore(subscribePasskeyFlag, readPasskeyFlag, () => false);
  const ceremony = useRef(0); // id of the button-started ceremony whose answer still counts
  const input = useRef<HTMLInputElement>(null);
  const field = useRef<HTMLDivElement>(null);
  const msgRef = useRef<HTMLParagraphElement>(null);

  // A countdown from before a reload carries on.
  useEffect(() => {
    const id = setTimeout(() => {
      const at = readUnlock();
      if (at > Date.now()) {
        setUnlockAt(at);
        setNow(Date.now());
        setMessage(copy.loginTooMany);
      } else writeUnlock(null);
    }, 0);
    return () => clearTimeout(id);
  }, []);

  useEffect(() => {
    if (!unlockAt) return;
    const tick = () => {
      const t = Date.now();
      setNow(t);
      if (t >= unlockAt) {
        setUnlockAt(0);
        setMessage((m) => (m === copy.loginTooMany ? null : m));
        writeUnlock(null);
      }
    };
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [unlockAt]);

  useEffect(() => {
    if (message) msgRef.current?.scrollIntoView({ block: "nearest", behavior: reducedMotion() ? "auto" : "smooth" });
  }, [message]);

  const waitSeconds = unlockAt ? Math.max(1, Math.ceil((unlockAt - now) / 1000)) : 0;
  const locked = waitSeconds > 0;
  const showPassword = !supported || !hasPasskey || open || locked;

  // The field is enabled again once the lock lifts: put the cursor back in it.
  const wasLocked = useRef(false);
  useEffect(() => {
    if (wasLocked.current && !locked) input.current?.focus();
    wasLocked.current = locked;
  }, [locked]);

  async function enter() {
    setSuccess(true);
    await new Promise((r) => setTimeout(r, reducedMotion() ? 0 : DRAW_MS));
    window.location.replace("/");
  }

  // Have the library and the sign-in options ready before the tap (Safari wants the ceremony to start right at the tap).
  // The challenge lasts 5 minutes, so renew when the page comes back or every minute.
  useEffect(() => {
    if (!supported) return;
    preloadPasskeyLib();
    const renew = async () => {
      if (loginCeremonyActive() || !loginOptionsStale()) return;
      // Stop the pending autofill ceremony before the new challenge cookie can replace its challenge,
      // then restart it on the new options (whether or not they could be fetched: no loop, the next renew is a minute away).
      cancelPasskeyPrompt();
      await prefetchLoginOptions();
      setEpoch((n) => n + 1);
    };
    void renew();
    const onVisible = () => {
      if (document.visibilityState === "visible") void renew();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    const id = setInterval(() => void renew(), 60_000);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      clearInterval(id);
    };
  }, [supported]);

  // Conditional UI: while the password field is on screen the keyboard can offer the passkey.
  useEffect(() => {
    if (!supported || !showPassword) return;
    let live = true;
    void loginWithPasskey(true).then((r) => {
      if (!live) return;
      if (r === "ok") void enter();
      else if (r === "failed") {
        setMessage(copy.passkeyFailed);
        void prefetchLoginOptions().then((renewed) => renewed && live && setEpoch((n) => n + 1));
      }
    });
    return () => {
      live = false;
      cancelPasskeyPrompt();
    };
  }, [supported, showPassword, epoch]);

  function dropPasskeyCeremony() {
    ceremony.current++; // whatever it answers later is ignored
    cancelPasskeyPrompt();
    setPasskeyBusy(false);
  }

  async function passkeyLogin() {
    if (passkeyBusy || success) return;
    const id = ++ceremony.current;
    setPasskeyBusy(true);
    setMessage(null);
    const timer = setTimeout(() => {
      if (ceremony.current === id) dropPasskeyCeremony();
    }, PASSKEY_TIMEOUT_MS);
    let r: Awaited<ReturnType<typeof loginWithPasskey>>;
    try {
      r = await loginWithPasskey(false);
    } catch {
      r = "failed";
    }
    clearTimeout(timer);
    if (ceremony.current !== id) return; // dropped: the password path took over
    setPasskeyBusy(false);
    if (r === "ok") await enter();
    else {
      if (r === "failed" || r === "revoked") setMessage(r === "revoked" ? copy.passkeyRevoked : copy.passkeyFailed);
      else if (r === "retry") setMessage(copy.passkeyRetry);
      await prefetchLoginOptions(); // a used challenge is gone: get the next one ready
      setEpoch((n) => n + 1); // and the autofill ceremony the tap interrupted starts again
    }
  }

  function openPassword() {
    if (passkeyBusy) dropPasskeyCeremony();
    setOpen(true);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || locked || success || password === "") return;
    setBusy(true);
    setMessage(null);
    setWrong(false);
    let res: Response;
    try {
      res = await fetch("/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
    } catch {
      setMessage(copy.loginOffline);
      setBusy(false);
      return;
    }
    if (res.ok) {
      try {
        sessionStorage.setItem(OFFER_FLAG, "1"); // the home offers to register a passkey, once
      } catch {
        /* no offer then */
      }
      await enter();
      return;
    }
    if (res.status === 401) {
      setMessage(copy.loginWrong);
      setWrong(true);
      const el = input.current;
      if (el) {
        el.focus();
        el.select();
      }
      if (!reducedMotion()) {
        field.current?.animate([{ transform: "translateX(0)" }, { transform: "translateX(6px)" }, { transform: "translateX(0)" }], {
          duration: 200,
          easing: "ease-out",
        });
      }
    } else if (res.status === 429) {
      const at = Date.now() + retryAfterSeconds(res.headers.get("Retry-After")) * 1000;
      writeUnlock(at);
      setNow(Date.now());
      setUnlockAt(at);
      setMessage(copy.loginTooMany);
    } else {
      setMessage(copy.loginFailed);
    }
    setBusy(false);
  }

  const label = success || busy ? copy.loginBusy : locked ? copy.loginWait(waitSeconds) : copy.loginSubmit;

  return (
    <main className="login">
      <div className="login-col">
        <svg className="login-mark" viewBox="0 0 100 100" width="64" height="64" aria-hidden="true">
          <circle cx="50" cy="50" r="46" fill="var(--action)" />
          <path
            key={success ? "again" : "first"}
            className="login-check"
            d="M29.88 51.44 L44.25 65.81 L71.56 35.63"
            pathLength={1}
            fill="none"
            stroke="var(--bg)"
            strokeWidth="10"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <h1 className="login-name">
          {copy.appNameA}
          <span>{copy.appNameB}</span>
        </h1>
        <p className="login-tagline">{copy.loginTagline}</p>
        <form className="login-form" onSubmit={submit}>
          {supported && hasPasskey && (
            <button type="button" className="login-btn login-btn-passkey" disabled={passkeyBusy || success} onClick={() => void passkeyLogin()}>
              {passkeyBusy || success ? copy.loginBusy : copy.passkeyLogin}
            </button>
          )}
          {supported && hasPasskey && !showPassword && (
            <button type="button" className="login-alt" onClick={openPassword}>
              {copy.passkeyPasswordLogin}
            </button>
          )}
          {showPassword && (
            <>
              <input type="text" name="username" autoComplete="username" value="me" readOnly hidden />
              <div ref={field} className={`login-field${wrong ? " is-wrong" : ""}`}>
                <input
                  ref={input}
                  className="login-input"
                  type={shown ? "text" : "password"}
                  name="password"
                  aria-label={copy.loginPassword}
                  placeholder={copy.loginPassword}
                  autoComplete="current-password webauthn"
                  autoFocus
                  value={password}
                  disabled={locked}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    setWrong(false);
                  }}
                />
                <button type="button" className="login-toggle" aria-label={copy.loginShowLabel} aria-pressed={shown} onClick={() => setShown((s) => !s)}>
                  {shown ? copy.loginHide : copy.loginShow}
                </button>
              </div>
              <button type="submit" className={`login-btn${locked ? " is-locked" : ""}`} disabled={busy || locked || success || password === ""}>
                {label}
              </button>
            </>
          )}
          {supported && !hasPasskey && (
            <button type="button" className="login-alt" disabled={passkeyBusy || success} onClick={() => void passkeyLogin()}>
              {passkeyBusy || success ? copy.loginBusy : copy.passkeyLogin}
            </button>
          )}
          <p ref={msgRef} className="login-msg" role="alert">
            {message}
          </p>
        </form>
      </div>
      <p className="login-foot">{copy.loginOnlyMe}</p>
    </main>
  );
}
