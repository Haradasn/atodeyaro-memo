import { expect, test } from "vitest";
import { dateTimeLabel, dayLabel, roundToQuarter, timeLabel } from "@/settings/format";

test("時刻は近い15分に丸める。日をまたぐときは 00:00。時刻でなければ null", () => {
  expect(roundToQuarter("07:30")).toBe("07:30");
  expect(roundToQuarter("08:07")).toBe("08:00");
  expect(roundToQuarter("08:08")).toBe("08:15");
  expect(roundToQuarter("22:52")).toBe("22:45");
  expect(roundToQuarter("22:53")).toBe("23:00");
  expect(roundToQuarter("23:53")).toBe("00:00");
  expect(roundToQuarter("")).toBeNull();
  expect(roundToQuarter("7:30")).toBeNull();
  expect(roundToQuarter("24:00")).toBeNull();
});

test("表示は日本時間：12/16 7:30、12/16、7:30", () => {
  expect(dateTimeLabel("2026-12-15T22:30:00.000Z")).toBe("12/16 7:30");
  expect(dateTimeLabel("2026-12-16T14:05:00.000Z")).toBe("12/16 23:05");
  expect(dateTimeLabel("2026-12-15T15:00:00.000Z")).toBe("12/16 0:00");
  expect(dayLabel("2026-12-13T14:59:00.000Z")).toBe("12/13");
  expect(dayLabel("2026-12-13T15:00:00.000Z")).toBe("12/14");
  expect(timeLabel("07:30")).toBe("7:30");
  expect(timeLabel("23:00")).toBe("23:00");
  expect(timeLabel("00:15")).toBe("0:15");
});
