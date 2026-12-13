/** Seconds to wait from a Retry-After header (delta-seconds or HTTP-date): clamped to 1-300, 60 when absent or unreadable. */
export function retryAfterSeconds(header: string | null, now = Date.now()): number {
  let s = NaN;
  if (header) {
    s = /^\d+$/.test(header.trim()) ? Number(header) : (Date.parse(header) - now) / 1000;
  }
  if (!Number.isFinite(s)) return 60;
  return Math.min(300, Math.max(1, Math.ceil(s)));
}
