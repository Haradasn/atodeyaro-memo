import { describe, expect, it } from "vitest";
import { retryAfterSeconds } from "@/lib/retry-after";

const now = Date.parse("2026-12-13T00:00:00Z");

describe("retryAfterSeconds", () => {
  it.each([
    ["3", 3],
    [" 12 ", 12],
    ["0", 1],
    ["9999", 300],
    [null, 60],
    ["", 60],
    ["garbage", 60],
  ])("seconds %s", (h, want) => {
    expect(retryAfterSeconds(h as string | null, now)).toBe(want);
  });
  it("HTTP-date in the future", () => {
    expect(retryAfterSeconds("Sun, 13 Dec 2026 00:00:45 GMT", now)).toBe(45);
  });
  it("HTTP-date in the past clamps to 1", () => {
    expect(retryAfterSeconds("Sat, 12 Dec 2026 00:00:00 GMT", now)).toBe(1);
  });
  it("far-future HTTP-date clamps to 300", () => {
    expect(retryAfterSeconds("Mon, 14 Dec 2026 00:00:00 GMT", now)).toBe(300);
  });
});
