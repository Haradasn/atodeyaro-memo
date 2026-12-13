import { copy } from "@/copy/ja";
import { PULL_THRESHOLD } from "./usePullToRefresh";

const R = 11;
const LEN = 2 * Math.PI * R;

/** The mark at the top while pulling (a ring drawn in proportion, filled at the threshold) and 「更新中」 after release. */
export function PullIndicator({ pull, refreshing, failed, announce }: { pull: number; refreshing: boolean; failed: boolean; announce: string }) {
  const progress = Math.min(pull / PULL_THRESHOLD, 1);
  const visible = pull > 0 || refreshing || failed;
  return (
    <>
      <div
        className="pull"
        aria-hidden="true"
        style={{
          opacity: visible ? 1 : 0,
          transform: `translateY(${refreshing || failed ? 0 : Math.min(pull, PULL_THRESHOLD) * 0.4}px)`,
          transition: pull > 0 ? "none" : "opacity 0.15s, transform 0.15s",
        }}
      >
        {refreshing || failed ? (
          <span className="pull-text">{refreshing ? copy.pullRefreshing : copy.actionFailed}</span>
        ) : (
          <svg className="pull-ring" viewBox="0 0 28 28" width="28" height="28">
            <circle
              cx="14"
              cy="14"
              r={R}
              fill={progress >= 1 ? "var(--action)" : "none"}
              stroke="var(--action)"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeDasharray={LEN}
              strokeDashoffset={LEN * (1 - progress)}
              transform="rotate(-90 14 14)"
            />
          </svg>
        )}
      </div>
      <span className="sr-only" aria-live="polite">
        {announce}
      </span>
    </>
  );
}
