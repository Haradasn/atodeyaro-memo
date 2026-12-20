"use client";

import { useRef, useState } from "react";
import { copy } from "@/copy/ja";
import { MEMO_TEXT_MAX } from "@/memos/limits";
import type { MemoDTO } from "@/memos/repo";
import { CharsLeft } from "./CharsLeft";
import type { OutboxOp } from "./outbox";

const SEND_TIMEOUT_MS = 8000; // after this the memo goes to the device queue (same key) instead of hanging

type Props = {
  onSaved: (memo: MemoDTO) => void;
  /** The server could not be reached: keep the memo on this device and send it later. */
  onQueued: (op: OutboxOp) => boolean;
  onUnauthorized: () => void;
  /** Logging out: nothing may be typed or sent meanwhile. */
  disabled?: boolean;
};

export function Composer({ onSaved, onQueued, onUnauthorized, disabled = false }: Props) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  // One key per attempt at one text: a retry of the same text is deduplicated server-side.
  const attempt = useRef<{ text: string; key: string } | null>(null);

  const tooLong = text.trim().length > MEMO_TEXT_MAX;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const value = text.trim();
    if (!value || busy || tooLong) return;
    if (attempt.current?.text !== value) attempt.current = { text: value, key: crypto.randomUUID() };
    const key = attempt.current.key;
    setBusy(true);
    setFailed(null);
    try {
      const res = await fetch("/api/memos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: value, source: "web", idempotencyKey: key }),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      if (res.status === 401) {
        // Session expired: keep the memo on this device (same key) so it is sent after the next login.
        if (onQueued({ kind: "create", text: value, idempotencyKey: key })) return onUnauthorized();
        setFailed(copy.sendFailed);
        return;
      }
      if (res.status >= 500) throw new TypeError(String(res.status)); // server trouble: same as offline
      if (!res.ok) {
        setFailed(res.status === 400 ? copy.sendTooLong : copy.sendFailed);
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
        setFailed(copy.sendFailed); // could not even keep it on this device: leave the text in the box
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
        disabled={disabled}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <button type="submit" className="composer-send" aria-label={copy.send} disabled={disabled || busy || tooLong || text.trim() === ""}>
        ↑
      </button>
      {text.trim() !== "" && <CharsLeft text={text} max={MEMO_TEXT_MAX} />}
      {failed && (
        <p className="composer-error meta" role="alert">
          {failed}
        </p>
      )}
    </form>
  );
}
