"use client";

import type { ReactNode } from "react";
import { copy } from "@/copy/ja";
import { usePullToRefresh } from "./usePullToRefresh";

const R = 11;
const LEN = 2 * Math.PI * R;

/**
 * The part of a screen that slides down when pulled, and the loader it uncovers: a ring drawn in proportion to the pull,
 * filled once releasing will refresh, turning while it does. Fixed elements (composer, toasts, sheets) stay outside.
 */
export function PullPage({ refresh, children }: { refresh: () => Promise<boolean>; children: ReactNode }) {
  const { phase, announce, pageRef, markRef } = usePullToRefresh(refresh);
  return (
    <>
      <div className="pull" ref={markRef} data-phase={phase} aria-hidden="true">
        {phase === "failed" ? (
          <span>{copy.actionFailed}</span>
        ) : (
          <>
            <svg className="pull-ring" viewBox="0 0 28 28" width="28" height="28">
              <circle cx="14" cy="14" r={R} strokeDasharray={LEN} style={{ "--len": LEN } as React.CSSProperties} />
            </svg>
            {phase === "refreshing" && <span className="pull-text">{copy.pullRefreshing}</span>}
          </>
        )}
      </div>
      <span className="sr-only" aria-live="polite">
        {announce}
      </span>
      <div className="pull-page" ref={pageRef} aria-busy={phase === "refreshing"}>
        {children}
      </div>
    </>
  );
}
