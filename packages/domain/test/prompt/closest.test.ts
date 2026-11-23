import { describe, expect, it } from "vitest";
import { closestTools, levenshtein, quotedNames } from "../../src/prompt/index.js";

describe("closestTools (FR-047)", () => {
  const offered = ["browser.navigate", "browser.read_page", "desktop.screenshot", "desktop.mouse", "clock.now", "fs.read", "memory.save"];
  it("most shared tokens first, then the smallest edit distance, at most 3", () => {
    expect(closestTools("browser.open", offered)).toEqual(["browser.navigate", "browser.read_page", "clock.now"]);
    expect(closestTools("desktop.screenshoot", offered)[0]).toBe("desktop.screenshot");
    expect(closestTools("screenshot", offered)[0]).toBe("desktop.screenshot");
    expect(closestTools("anything", offered)).toHaveLength(3);
  });
  it("is chosen only from the offered set, deterministic, and tolerant of an empty set", () => {
    expect(closestTools("fs.write", ["fs.read"])).toEqual(["fs.read"]);
    expect(closestTools("fs.write", [])).toEqual([]);
    expect(closestTools("x", offered)).toEqual(closestTools("x", [...offered].reverse()));
    expect(closestTools("browser.open", ["a", "a", "b"])).toHaveLength(2); // no duplicates
  });
  it("levenshtein basics", () => {
    expect(levenshtein("kitten", "sitting")).toBe(3);
    expect(levenshtein("", "abc")).toBe(3);
    expect(levenshtein("same", "same")).toBe(0);
  });
  it("quotedNames sorts, dedupes and keeps at most 10", () => {
    expect(quotedNames(["Main", "Lab", "Main"])).toBe('"Lab", "Main"');
    const many = Array.from({ length: 14 }, (_, i) => `n${String(i).padStart(2, "0")}`);
    expect(quotedNames(many).split(", ")).toHaveLength(10);
    expect(quotedNames(many).startsWith('"n00"')).toBe(true);
  });
});
