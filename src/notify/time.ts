/** Wall-clock helpers for Asia/Tokyo (fixed +9h, no DST). */

const OFFSET_MS = 9 * 3_600_000;
export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;

/** YYYY-MM-DD of `d` in Tokyo. */
export function tokyoDay(d: Date): string {
  return new Date(d.getTime() + OFFSET_MS).toISOString().slice(0, 10);
}

/** The instant of `hm` (HH:MM) on Tokyo day `day`. */
export function atTokyo(day: string, hm: string): Date {
  return new Date(`${day}T${hm}:00+09:00`);
}

export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/** Minutes since Tokyo midnight. */
export function tokyoMinutes(d: Date): number {
  const t = new Date(d.getTime() + OFFSET_MS);
  return t.getUTCHours() * 60 + t.getUTCMinutes();
}

export function hmMinutes(hm: string): number {
  const [h, m] = hm.split(":").map(Number);
  return h * 60 + m;
}

export const isHm = (s: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
