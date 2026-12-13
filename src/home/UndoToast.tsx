"use client";

import { copy } from "@/copy/ja";

export function UndoToast({ message, onUndo }: { message: string; onUndo: () => void }) {
  return (
    <div className="toast toast-undo" role="status">
      <span>{message}</span>
      <button type="button" className="toast-undo-btn" onClick={onUndo}>
        {copy.undo}
      </button>
    </div>
  );
}
