"use client";

import { useRef, useState } from "react";
import { copy } from "@/copy/ja";
import type { MemoDTO } from "@/memos/repo";
import type { OutboxOp } from "./outbox";

type Props = {
  onSaved: (memo: MemoDTO) => void;
  /** The server could not be reached: keep the memo on this device and send it later. */
  onQueued: (op: OutboxOp) => boolean;
  onUnauthorized: () => void;
};

export function Composer({ onSaved, onQueued, onUnauthorized }: Props) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // One key per attempt at one text: a retry of the same text is deduplicated server-side.
  const attempt = useRef<{ text: string; key: string } | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const value = text.trim();
    if (!value || busy) return;
    if (attempt.current?.text !== value) attempt.current = { text: value, key: crypto.randomUUID() };
    const key = attempt.current.key;
    setBusy(true);
    setFailed(false);
    try {
      const res = await fetch("/api/memos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: value, source: "web", idempotencyKey: key }),
      });
      if (res.status === 401) return onUnauthorized();
      if (res.status >= 500) throw new TypeError(String(res.status)); // server trouble: same as offline
      if (!res.ok) {
        setFailed(true);
        return;
      }
      const { memo } = (await res.json()) as { memo: MemoDTO };
      attempt.current = null;
      setText("");
      onSaved(memo);
    } catch {
      // Network error: queue it under the same key, so a later send cannot duplicate it.
      if (onQueued({ kind: "create", text: value, idempotencyKey: key })) {
        attempt.current = null;
        setText("");
      } else {
        setFailed(true); // could not even keep it on this device: leave the text in the box
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="composer" onSubmit={submit}>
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
