import { describe, expect, it } from "vitest";
import { fmtRate } from "../src/features/dashboard/format";
import { fromTarget, parseOpen, toTarget } from "../src/features/workspace/side/open-param";

describe("overview helpers", () => {
  it("shows a success rate as a whole percentage and a dash when nothing finished", () => {
    expect(fmtRate(null)).toBe("—");
    expect(fmtRate(0)).toBe("0%");
    expect(fmtRate(0.5)).toBe("50%");
    expect(fmtRate(2 / 3)).toBe("67%");
  });
  it("accepts `overview` as an open target and round-trips it", () => {
    expect(parseOpen("overview")).toBe("overview");
    expect(toTarget("overview")).toEqual({ kind: "overview" });
    expect(fromTarget({ kind: "overview" })).toBe("overview");
    expect(parseOpen("overview:1")).toBeUndefined();
  });
});
