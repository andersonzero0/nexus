import { describe, expect, it } from "vitest";
import { diffLines } from "../../src/shared/lib/line-diff";

describe("diffLines", () => {
  it("identical texts are all equal", () => {
    expect(diffLines("a\nb\nc", "a\nb\nc")).toEqual([{ type: "equal", line: "a" }, { type: "equal", line: "b" }, { type: "equal", line: "c" }]);
  });
  it("marks added and removed lines", () => {
    expect(diffLines("a\nb\nc", "a\nx\nc")).toEqual([{ type: "equal", line: "a" }, { type: "remove", line: "b" }, { type: "add", line: "x" }, { type: "equal", line: "c" }]);
    expect(diffLines("a\nc", "a\nb\nc")).toEqual([{ type: "equal", line: "a" }, { type: "add", line: "b" }, { type: "equal", line: "c" }]);
    expect(diffLines("a\nb\nc", "a\nc")).toEqual([{ type: "equal", line: "a" }, { type: "remove", line: "b" }, { type: "equal", line: "c" }]);
  });
  it("an empty side is all added or all removed; two empty texts have no lines", () => {
    expect(diffLines("", "x\ny")).toEqual([{ type: "add", line: "x" }, { type: "add", line: "y" }]);
    expect(diffLines("x\ny", "")).toEqual([{ type: "remove", line: "x" }, { type: "remove", line: "y" }]);
    expect(diffLines("", "")).toEqual([]);
  });
  it("is deterministic and reconstructs both sides", () => {
    const before = "1\n2\n3\n4\n5";
    const after = "1\n3\n3.5\n5\n6";
    const d = diffLines(before, after);
    expect(diffLines(before, after)).toEqual(d);
    expect(d.filter((l) => l.type !== "add").map((l) => l.line).join("\n")).toBe(before);
    expect(d.filter((l) => l.type !== "remove").map((l) => l.line).join("\n")).toBe(after);
  });
  it("handles a moved line as a remove plus an add", () => {
    const d = diffLines("a\nb", "b\na");
    expect(d.filter((l) => l.type === "equal")).toHaveLength(1);
    expect(d.filter((l) => l.type !== "equal")).toHaveLength(2);
  });
});
