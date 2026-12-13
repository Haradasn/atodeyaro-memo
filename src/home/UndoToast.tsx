"use client";

import { copy } from "@/copy/ja";

export function UndoToast({ message, hint, onUndo }: { message: string; hint?: string; onUndo: () => void }) {
  return (
    <div className="toast toast-undo" role="status">
      <span className="toast-text">
        <span>{message}</span>
        {hint && <span className="toast-hint">{hint}</span>}
      </span>
      <button type="button" className="toast-undo-btn" onClick={onUndo}>
        {copy.undo}
      </button>
    </div>
  );
}
