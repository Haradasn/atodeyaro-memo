"use client";

import { useEffect, useRef, useState } from "react";
import { copy } from "@/copy/ja";
import { retryAfterSeconds } from "@/lib/retry-after";

const UNLOCK_KEY = "atodeyaro:login-unlock";
const DRAW_MS = 350;
const MAX_WAIT_MS = 300_000;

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
        setTimeout(() => input.current?.focus(), 0); // the field is enabled again on the next render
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
      setSuccess(true);
      await new Promise((r) => setTimeout(r, reducedMotion() ? 0 : DRAW_MS));
      window.location.replace("/");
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
          <input type="text" name="username" autoComplete="username" value="me" readOnly hidden />
          <div ref={field} className={`login-field${wrong ? " is-wrong" : ""}`}>
            <input
              ref={input}
              className="login-input"
              type={shown ? "text" : "password"}
              name="password"
              aria-label={copy.loginPassword}
              placeholder={copy.loginPassword}
              autoComplete="current-password"
              autoFocus
              value={password}
              disabled={locked}
              onChange={(e) => {
                setPassword(e.target.value);
                setWrong(false);
              }}
            />
            <button
              type="button"
              className="login-toggle"
              aria-label={shown ? copy.loginHideLabel : copy.loginShowLabel}
              aria-pressed={shown}
              onClick={() => setShown((s) => !s)}>
              {shown ? copy.loginHide : copy.loginShow}
            </button>
          </div>
          <button type="submit" className={`login-btn${locked ? " is-locked" : ""}`} disabled={busy || locked || success || password === ""}>
            {label}
          </button>
          <p ref={msgRef} className="login-msg" role="alert">
            {message}
          </p>
        </form>
      </div>
      <p className="login-foot">{copy.loginOnlyMe}</p>
    </main>
  );
}
