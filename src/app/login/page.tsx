"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { copy } from "@/copy/ja";

export default function LoginPage() {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      if (res.ok) {
        router.replace("/");
        router.refresh();
        return;
      }
      setMessage(res.status === 401 ? copy.loginWrong : copy.loginFailed);
    } catch {
      setMessage(copy.loginFailed);
    }
    setBusy(false);
  }

  return (
    <main style={{ maxWidth: 360, margin: "0 auto", padding: "20vh 16px 0" }}>
      <form onSubmit={submit} style={{ display: "grid", gap: 12 }}>
        <input
          type="password"
          aria-label={copy.loginPassword}
          placeholder={copy.loginPassword}
          autoComplete="current-password"
          autoFocus
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          style={{
            font: "inherit",
            fontSize: 16,
            padding: "12px 14px",
            border: "1px solid color-mix(in srgb, var(--text) 30%, transparent)",
            borderRadius: 10,
            background: "transparent",
            color: "var(--text)",
          }}
        />
        <button
          type="submit"
          disabled={busy || password === ""}
          style={{
            font: "inherit",
            fontSize: 16,
            fontWeight: 600,
            padding: "12px 14px",
            minHeight: 44,
            border: 0,
            borderRadius: 10,
            background: "var(--action)",
            color: "var(--bg)",
            opacity: busy || password === "" ? 0.5 : 1,
          }}
        >
          {copy.loginSubmit}
        </button>
        <p role="alert" style={{ margin: 0, minHeight: "1.5em", color: "var(--deadline)" }}>
          {message}
        </p>
      </form>
    </main>
  );
}
