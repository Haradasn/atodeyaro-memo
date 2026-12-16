/** Display helpers for the settings screen. Everything is Asia/Tokyo, like the rest of the app. */

const parts = (iso: string, opts: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", hourCycle: "h23", ...opts }).formatToParts(new Date(iso));
const pick = (p: Intl.DateTimeFormatPart[], t: string) => p.find((x) => x.type === t)?.value ?? "";

/** 「12/16」 */
export function dayLabel(iso: string): string {
  const p = parts(iso, { month: "numeric", day: "numeric" });
  return `${pick(p, "month")}/${pick(p, "day")}`;
}

/** 「12/16 7:30」 */
export function dateTimeLabel(iso: string): string {
  const p = parts(iso, { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" });
  return `${pick(p, "month")}/${pick(p, "day")} ${pick(p, "hour")}:${pick(p, "minute")}`;
}

/** 「07:30」 -> 「7:30」 */
export const timeLabel = (hm: string): string => `${Number(hm.slice(0, 2))}:${hm.slice(3)}`;

/** The nearest quarter hour of HH:MM (23:53 -> 00:00); null when it is not a time. */
export function roundToQuarter(hm: string): string | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hm);
  if (!m) return null;
  const total = (Math.round((Number(m[1]) * 60 + Number(m[2])) / 15) * 15) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}
