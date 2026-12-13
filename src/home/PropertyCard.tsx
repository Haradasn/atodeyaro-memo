"use client";

import { useState } from "react";
import { categoryOrder, copy, effortChoices } from "@/copy/ja";
import type { EditableField } from "@/db/schema";
import type { MemoDTO } from "@/memos/repo";

type Row = "deadline" | "effortMinutes" | "category";

/** The Tokyo calendar date (YYYY-MM-DD) of an instant, for the date input. */
const tokyoDate = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo" }).format(new Date(iso));

/** 「12/20(土)」 in Asia/Tokyo. */
function formatDeadline(iso: string): string {
  const parts = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", weekday: "short" }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("month")}/${get("day")}(${get("weekday")})`;
}

type Props = {
  memo: MemoDTO;
  patch: (body: object) => Promise<boolean>;
  /** Rows whose value the AI just changed (they flash). */
  flash?: EditableField[];
};

/** 締め切り / 作業量 / 分類: one row open at a time; choosing saves and closes. */
export function PropertyCard({ memo, patch, flash = [] }: Props) {
  const [open, setOpen] = useState<Row | null>(null);
  const category = categoryOrder.find((c) => c === memo.category) ?? copy.fallbackCategory;
  const effortLabel = effortChoices.find(([, m]) => m === memo.effortMinutes)?.[0] ?? (memo.effortMinutes ? `${memo.effortMinutes}分` : null);

  /** Saves through the sheet's queue and closes the row at once; a failure shows the sheet's notice and the value stays. */
  function choose(body: object) {
    setOpen(null);
    void patch(body);
  }

  function renderRow(row: Row, label: string, value: string, empty: boolean, body: React.ReactNode) {
    const isOpen = open === row;
    const edited = memo.userEdited.includes(row);
    return (
      <div className="prop-row">
        <button
          type="button"
          className="prop-head"
          aria-expanded={isOpen}
          aria-controls={`prop-${row}`}
          onClick={() => setOpen(isOpen ? null : row)}
        >
          <span className="prop-label">{label}</span>
          <span className={row === "deadline" && memo.deadline ? "prop-value prop-deadline" : "prop-value"} data-empty={empty || undefined} data-ai={!edited || undefined} data-flash={flash.includes(row) || undefined}>
            {edited && <span className="prop-dot" role="img" aria-label={copy.handEdited} />}
            {value}
          </span>
          <span className="prop-chevron" aria-hidden="true">
            ›
          </span>
        </button>
        {isOpen && (
          <div className="prop-body" id={`prop-${row}`}>
            {body}
            {edited && <LeaveToAi field={row} patch={patch} />}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="prop-card">
      {renderRow(
        "deadline",
        copy.deadline,
        memo.deadline ? formatDeadline(memo.deadline) : copy.deadlineNone,
        !memo.deadline,
        <div className="prop-chips">
          <input
            type="date"
            className="prop-date"
            aria-label={copy.deadlineDate}
            value={memo.deadline ? tokyoDate(memo.deadline) : ""}
            onChange={(e) => {
              // saves on every change but stays open: typing passes through partial dates; the row closes on blur
              const v = e.target.value;
              if (v) void patch({ deadline: `${v}T23:59:00+09:00` });
              else if (memo.deadline) void patch({ deadline: null });
            }}
            onBlur={() => setOpen((cur) => (cur === "deadline" ? null : cur))}
          />
          {memo.deadline && (
            <button type="button" className="prop-text-btn" onClick={() => choose({ deadline: null })}>
              {copy.clearDeadline}
            </button>
          )}
        </div>,
      )}
      {renderRow(
        "effortMinutes",
        copy.effort,
        effortLabel ?? copy.effortNone,
        !effortLabel,
        <div className="prop-chips prop-chips-grid" role="group" aria-label={copy.effort}>
          {effortChoices.map(([label, minutes]) => (
            <button
              key={minutes}
              type="button"
              className="sheet-chip"
              aria-pressed={memo.effortMinutes === minutes}
              onClick={() => choose({ effortMinutes: memo.effortMinutes === minutes ? null : minutes })}
            >
              {label}
            </button>
          ))}
        </div>,
      )}
      {renderRow(
        "category",
        copy.category,
        category,
        false,
        <div className="prop-chips prop-chips-col" role="group" aria-label={copy.category}>
          {categoryOrder.map((name) => (
            <button
              key={name}
              type="button"
              className="sheet-chip"
              aria-pressed={category === name}
              onClick={() => (category === name ? setOpen(null) : choose({ category: name }))}
            >
              {name}
            </button>
          ))}
        </div>,
      )}
    </div>
  );
}

/** 「自分で決めた ・ AIに任せる」: gives the field back to the AI. */
export function LeaveToAi({ field, patch, keepFocus }: { field: EditableField; patch: (body: object) => Promise<boolean>; keepFocus?: boolean }) {
  return (
    <p className="prop-release">
      <span>{copy.handEdited}</span>
      <span aria-hidden="true"> ・ </span>
      <button
        type="button"
        className="prop-text-btn prop-ai"
        onMouseDown={keepFocus ? (e) => e.preventDefault() : undefined} // the title keeps its focus (and so this line) while it is tapped
        onClick={() => void patch({ release: [field] })}
      >
        {copy.leaveToAi}
      </button>
    </p>
  );
}
