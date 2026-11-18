import { describe, expect, it } from "vitest";
import { fmtBytes, fmtCost, fmtDuration } from "../src/features/history/format";

describe("history formatting", () => {
  it("formats durations from milliseconds to minutes and shows a dash for unfinished runs", () => {
    expect(fmtDuration(null)).toBe("—");
    expect(fmtDuration(250)).toBe("250 ms");
    expect(fmtDuration(1500)).toBe("1.5 s");
    expect(fmtDuration(125_000)).toBe("2 min 5 s");
  });
  it("tells an unknown price from zero and from a tiny amount", () => {
    expect(fmtCost(null)).toBe("cost unknown");
    expect(fmtCost(0)).toBe("$0.00");
    expect(fmtCost(0.004)).toBe("<$0.01");
    expect(fmtCost(1.234)).toBe("$1.23");
  });
  it("formats sizes", () => {
    expect(fmtBytes(10)).toBe("10 B");
    expect(fmtBytes(2048)).toBe("2.0 KB");
    expect(fmtBytes(3 * 1024 * 1024)).toBe("3.0 MB");
  });
});
