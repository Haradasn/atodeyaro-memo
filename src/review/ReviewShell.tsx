"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { categoryOrder, copy } from "@/copy/ja";
import { CharsLeft } from "@/home/CharsLeft";
import { ANSWER_MAX } from "@/memos/limits";
import type { MemoDTO } from "@/memos/repo";
import type { ReviewData, ReviewQuestion } from "./repo";

type Step = { kind: "question"; q: ReviewQuestion; n: number } | { kind: "tomorrow" } | { kind: "feedback" } | { kind: "bye" };

function stepsOf(d: ReviewData): Step[] {
  const steps: Step[] = d.questions.map((q, i) => ({ kind: "question", q, n: i + 1 }));
  steps.push({ kind: "tomorrow" });
  if (d.feedback) steps.push({ kind: "feedback" });
  steps.push({ kind: "bye" });
  return steps;
}

function restOf(open: MemoDTO[]): ReviewData["rest"] {
  const rest = open.slice(3);
  const byCategory = categoryOrder
    .map((name) => ({ name, count: rest.filter((m) => (categoryOrder.find((c) => c === m.category) ?? copy.fallbackCategory) === name).length }))
    .filter((c) => c.count > 0);
  return { total: rest.length, byCategory };
}

/** The night review: one card per step, in indigo. Questions → tomorrow's three → (one reminder to judge) → good night. */
export function ReviewShell() {
  const [data, setData] = useState<ReviewData | null>(null);
  const [failed, setFailed] = useState(false);
  const [index, setIndex] = useState(0);
  const [top, setTop] = useState<MemoDTO[]>([]);
  const [rest, setRest] = useState<ReviewData["rest"]>({ total: 0, byCategory: [] });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [text, setText] = useState("");

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const res = await fetch("/api/review");
      if (res.status === 401) return window.location.replace("/login");
      if (!res.ok) throw new Error(String(res.status));
      const d = (await res.json()) as ReviewData;
      setData(d);
      setTop(d.top);
      setRest(d.rest);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load(); // eslint-disable-line react-hooks/set-state-in-effect -- fetch on mount
  }, [load]);

  if (!data) {
    return (
      <main className="review">
        {failed ? (
          <button type="button" className="review-btn" onClick={() => void load()}>
            {copy.reviewLoadFailed}
          </button>
        ) : (
          <div className="review-card review-skeleton" aria-hidden="true" />
        )}
      </main>
    );
  }

  const steps = stepsOf(data);
  const step = steps[Math.min(index, steps.length - 1)];
  const counted = steps.length - 1; // 「おしまい」 is not a step to do
  const next = () => {
    setText("");
    setNotice(null);
    setIndex((i) => i + 1);
  };

  async function answer(q: ReviewQuestion, value: string) {
    const a = value.trim();
    if (!a || busy) return;
    setBusy(true);
    try {
      const res = await fetch("/api/review/answer", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ memoId: q.memoId, answer: a }),
      });
      if (res.status === 401) return window.location.replace("/login");
      if (!res.ok && res.status !== 404) throw new Error(String(res.status));
      next();
    } catch {
      setNotice(copy.editFailed);
    } finally {
      setBusy(false);
    }
  }

  async function move(id: string, dir: "up" | "down") {
    if (busy) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/memos/${id}/move`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ dir }),
      });
      if (res.status === 401) return window.location.replace("/login");
      if (!res.ok) throw new Error(String(res.status));
      const list = await fetch("/api/memos");
      if (!list.ok) throw new Error(String(list.status));
      const { memos } = (await list.json()) as { memos: MemoDTO[] };
      setTop(memos.slice(0, 3));
      setRest(restOf(memos));
    } catch {
      setNotice(copy.editFailed);
    } finally {
      setBusy(false);
    }
  }

  async function judge(verdict: "early" | "right" | "late") {
    if (!data?.feedback || busy) return;
    setBusy(true);
    try {
      await fetch("/api/review/feedback", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ notificationId: data.feedback.notificationId, verdict }),
      });
    } catch {
      /* optional card: never block the good night */
    } finally {
      setBusy(false);
      next();
    }
  }

  return (
    <main className="review">
      <header className="review-head">
        <p className="review-hello">{data.questions.length > 0 ? copy.reviewHello : copy.reviewHelloNoQuestions}</p>
        {step.kind !== "bye" && (
          <ol className="review-dots" aria-label={copy.reviewProgress(index + 1, counted)}>
            {steps.slice(0, counted).map((_, i) => (
              <li key={i} className={i === index ? "review-dot review-dot-now" : i < index ? "review-dot review-dot-done" : "review-dot"} />
            ))}
          </ol>
        )}
      </header>

      {step.kind === "question" && (
        <section className="review-card" aria-label={copy.reviewQuestionOf(step.n, data.questions.length)}>
          <p className="review-sub">{copy.reviewQuestionOf(step.n, data.questions.length)}</p>
          <p className="review-memo">{copy.quoted(step.q.rawText)}</p>
          <h1 className="review-question">{step.q.question}</h1>
          {step.q.candidates.length > 0 && (
            <div className="review-choices">
              {step.q.candidates.map((c) => (
                <button key={c} type="button" className="review-choice" disabled={busy} onClick={() => void answer(step.q, c)}>
                  {c}
                </button>
              ))}
            </div>
          )}
          <form
            className="review-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (text.trim().length <= ANSWER_MAX) void answer(step.q, text);
            }}
          >
            <input
              className="review-input"
              value={text}
              placeholder={copy.reviewAnswerPlaceholder}
              aria-label={copy.reviewAnswerPlaceholder}
              onChange={(e) => setText(e.target.value)}
            />
            <button type="submit" className="review-btn review-btn-main" disabled={busy || !text.trim() || text.trim().length > ANSWER_MAX}>
              {copy.reviewAnswer}
            </button>
            {text.trim() !== "" && <CharsLeft text={text} max={ANSWER_MAX} />}
          </form>
          <button type="button" className="review-btn review-skip" disabled={busy} onClick={next}>
            {copy.reviewSkip}
          </button>
        </section>
      )}

      {step.kind === "tomorrow" && (
        <section className="review-card" aria-label={copy.reviewTomorrow}>
          <h1 className="review-title">{copy.reviewTomorrow}</h1>
          {top.length === 0 ? (
            <p className="review-sub">{copy.reviewNothing}</p>
          ) : (
            <ol className="review-top">
              {top.map((m, i) => (
                <li key={m.id} className="review-top-row" data-review-top>
                  <span className="review-top-rank">{i + 1}</span>
                  <span className="review-top-title">{m.title ?? m.rawText}</span>
                  <span className="review-top-moves">
                    <button type="button" className="review-move" aria-label={`${m.title ?? m.rawText}を${copy.moveUp}`} disabled={busy || i === 0} onClick={() => void move(m.id, "up")}>
                      ↑
                    </button>
                    <button
                      type="button"
                      className="review-move"
                      aria-label={`${m.title ?? m.rawText}を${copy.moveDown}`}
                      disabled={busy || (i === top.length - 1 && rest.total === 0)}
                      onClick={() => void move(m.id, "down")}
                    >
                      ↓
                    </button>
                  </span>
                </li>
              ))}
            </ol>
          )}
          {rest.total > 0 && (
            <p className="review-sub review-rest">
              {copy.reviewRest(rest.total, rest.byCategory.map((c) => `${c.name}${c.count}`).join("・"))}
            </p>
          )}
          <button type="button" className="review-btn review-btn-main" disabled={busy} onClick={next}>
            {copy.reviewOk}
          </button>
        </section>
      )}

      {step.kind === "feedback" && data.feedback && (
        <section className="review-card" aria-label={copy.reviewFeedback(data.feedback.memoTitle)}>
          <h1 className="review-question">{copy.reviewFeedback(data.feedback.memoTitle)}</h1>
          <div className="review-choices">
            <button type="button" className="review-choice" disabled={busy} onClick={() => void judge("early")}>
              {copy.reviewEarly}
            </button>
            <button type="button" className="review-choice" disabled={busy} onClick={() => void judge("right")}>
              {copy.reviewRight}
            </button>
            <button type="button" className="review-choice" disabled={busy} onClick={() => void judge("late")}>
              {copy.reviewLate}
            </button>
          </div>
          <button type="button" className="review-btn review-skip" disabled={busy} onClick={next}>
            {copy.reviewSkip}
          </button>
        </section>
      )}

      {step.kind === "bye" && (
        <section className="review-card review-bye" aria-label={copy.reviewBye}>
          <h1 className="review-title">{copy.reviewBye}</h1>
          <Link href="/" className="review-btn">
            {copy.reviewHome}
          </Link>
        </section>
      )}

      {notice && (
        <div className="toasts">
          <div className="toast" role="alert">
            {notice}
          </div>
        </div>
      )}
    </main>
  );
}
