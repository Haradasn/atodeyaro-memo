import { addDays, atTokyo, DAY_MS, HOUR_MS, hmMinutes, tokyoDay, tokyoMinutes } from "./time";

/** A missed morning/night slot is still sent this long after its time (then it is skipped for the day). */
export const CATCH_UP_MS = 3 * HOUR_MS;
/** Morning and night always have their place under the daily cap. */
export const RESERVED_PER_DAY = 2;
const DEFAULT_EFFORT_MIN = 60;
const MIN_LEAD_MS = DAY_MS;
const LEAD_PER_EFFORT = 16; // lead time = effort × 16 (3h -> 2 days), at least a day
export const FACTOR_MIN = 0.5;
export const FACTOR_MAX = 2;

export type Slot = { day: string; at: Date };

/** The morning/night slot (time `hm`) that is due at `now`: on today's or yesterday's date, within the catch-up window. */
export function dueSlot(now: Date, hm: string): Slot | null {
  const today = tokyoDay(now);
  for (const day of [today, addDays(today, -1)]) {
    const at = atTokyo(day, hm);
    if (now.getTime() >= at.getTime() && now.getTime() < at.getTime() + CATCH_UP_MS) return { day, at };
  }
  return null;
}

/**
 * The evening a night slot belongs to: a night time before noon (0:00, 1:30) closes the day before. Changing the
 * time across midnight then neither skips an evening nor sends it twice.
 */
export function nightOf(slot: Slot, hm: string): string {
  return hmMinutes(hm) < 12 * 60 ? addDays(slot.day, -1) : slot.day;
}

/**
 * When to remind about a memo: deadline minus max(1 day, effort × 16) × factor, at 12:00 (Tokyo) of that day.
 * Without an effort estimate an hour is assumed. A 15-minute call due Friday -> Thursday noon; 3 hours -> Wednesday noon.
 */
export function remindAt(deadline: Date, effortMinutes: number | null, factor: number): Date {
  const effort = effortMinutes ?? DEFAULT_EFFORT_MIN;
  const lead = Math.max(MIN_LEAD_MS, effort * 60_000 * LEAD_PER_EFFORT) * clampFactor(factor);
  return atTokyo(tokyoDay(new Date(deadline.getTime() - lead)), "12:00");
}

export const clampFactor = (f: number) => Math.min(FACTOR_MAX, Math.max(FACTOR_MIN, Number.isFinite(f) ? f : 1));

/** Night (from the night time) until the morning time: reminders wait for the morning notification. */
export function isQuiet(now: Date, morning: string, night: string): boolean {
  const m = tokyoMinutes(now);
  const a = hmMinutes(morning);
  const b = hmMinutes(night);
  return a < b ? m < a || m >= b : m >= b && m < a;
}

/** The next morning-time instant strictly after `now`. */
export function nextMorning(now: Date, morning: string): Date {
  const today = atTokyo(tokyoDay(now), morning);
  return today.getTime() > now.getTime() ? today : atTokyo(addDays(tokyoDay(now), 1), morning);
}

export type ReminderCandidate = { memoId: string; deadline: Date; effortMinutes: number | null };

/**
 * Which due reminders to send now. Sorted by deadline. Outside quiet hours, up to
 * (cap − 2 − reminders already sent today) go out; the rest wait for the next morning — except those the next
 * morning would be too late for (next morning + effort is past the deadline), which go out regardless of the cap.
 */
export function chooseReminders(
  due: ReminderCandidate[],
  opts: { now: Date; morning: string; night: string; dailyCap: number; remindersSentToday: number },
): { send: ReminderCandidate[]; wait: ReminderCandidate[] } {
  const sorted = [...due].sort((a, b) => a.deadline.getTime() - b.deadline.getTime());
  const quiet = isQuiet(opts.now, opts.morning, opts.night);
  let allowance = quiet ? 0 : Math.max(0, opts.dailyCap - RESERVED_PER_DAY - opts.remindersSentToday);
  const morningAt = nextMorning(opts.now, opts.morning).getTime();
  const send: ReminderCandidate[] = [];
  const wait: ReminderCandidate[] = [];
  for (const r of sorted) {
    const tooLateTomorrow = morningAt + (r.effortMinutes ?? DEFAULT_EFFORT_MIN) * 60_000 >= r.deadline.getTime();
    if (allowance > 0) {
      allowance--;
      send.push(r);
    } else if (tooLateTomorrow) send.push(r);
    else wait.push(r);
  }
  return { send, wait };
}

export type Verdict = "early" | "right" | "late";

/** The reminder's timing as told by what happened next, or null when only asking can tell. "skip" = nothing to learn. */
export function inferVerdict(
  r: { sentAt: Date; deadline: Date },
  memo: { status: "open" | "done" | "dropped"; doneAt: Date | null },
  now: Date,
): Verdict | "skip" | "wait" | null {
  if (memo.status === "dropped") return "skip";
  if (memo.status === "done" && memo.doneAt) {
    if (memo.doneAt.getTime() > r.deadline.getTime()) return "late";
    if (memo.doneAt.getTime() - r.sentAt.getTime() <= DAY_MS) return "right";
    return null;
  }
  if (memo.status === "open") return now.getTime() > r.deadline.getTime() ? "late" : "wait";
  return "skip";
}

/** Early -> shorter lead next time; late -> longer. */
export function nextFactor(factor: number, v: Verdict): number {
  if (v === "right") return clampFactor(factor);
  return clampFactor(factor * (v === "early" ? 0.8 : 1.25));
}
