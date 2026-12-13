"use client";

import { useEffect, useRef, useState } from "react";
import { copy } from "@/copy/ja";
import type { MemoDTO } from "@/memos/repo";

type Props = {
  onSaved: (memo: MemoDTO) => void;
  onUnauthorized: () => void;
};

export function Composer({ onSaved, onUnauthorized }: Props) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [lift, setLift] = useState(0);
  const [failed, setFailed] = useState(false);
  // One key per attempt at one text: a retry of the same text is deduplicated server-side.
  const attempt = useRef<{ text: string; key: string } | null>(null);

  // Keep the bar above the on-screen keyboard.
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

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const value = text.trim();
    if (!value || busy) return;
    if (attempt.current?.text !== value) attempt.current = { text: value, key: crypto.randomUUID() };
    setBusy(true);
    setFailed(false);
    try {
      const res = await fetch("/api/memos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: value, source: "web", idempotencyKey: attempt.current.key }),
      });
      if (res.status === 401) return onUnauthorized();
      if (!res.ok) throw new Error(String(res.status));
      const { memo } = (await res.json()) as { memo: MemoDTO };
      attempt.current = null;
      setText("");
      onSaved(memo);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="composer" style={{ bottom: lift }} onSubmit={submit}>
      <input
        className="composer-input"
        type="text"
        enterKeyHint="send"
        autoComplete="off"
        aria-label={copy.composerPlaceholder}
        placeholder={copy.composerPlaceholder}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <button type="submit" className="composer-send" aria-label={copy.send} disabled={busy || text.trim() === ""}>
        ↑
      </button>
      {failed && (
        <p className="composer-error meta" role="alert">
          {copy.sendFailed}
        </p>
      )}
    </form>
  );
}
