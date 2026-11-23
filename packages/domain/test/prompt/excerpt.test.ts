import { describe, expect, it } from "vitest";
import { excerpt, outputRef, readFind, readRange } from "../../src/prompt/index.js";

const lines = (n: number, w = 10): string => Array.from({ length: n }, (_, i) => String(i + 1).padStart(w - 1, "0")).join("\n");

describe("outputRef", () => {
  it("is 'o' + 6 Crockford base32 chars, stable per id", () => {
    const r = outputRef("0192f0a0-0000-7000-8000-000000000001");
    expect(r).toMatch(/^o[0-9abcdefghjkmnpqrstvwxyz]{6}$/);
    expect(outputRef("0192f0a0-0000-7000-8000-000000000001")).toBe(r);
    expect(outputRef("0192f0a0-0000-7000-8000-000000000002")).not.toBe(r);
  });
});

describe("excerpt", () => {
  it("leaves text within the budget unchanged", () => {
    expect(excerpt("abc", 3, "oabcdef")).toEqual({ excerpted: false, text: "abc" });
  });

  it("keeps head 2/3 and tail 1/3 of the budget on line boundaries, with the exact marker", () => {
    const text = lines(1000); // 1000 lines of 9 chars + newline
    const r = excerpt(text, 300, "o7k2m9q");
    expect(r.excerpted).toBe(true);
    const parts = r.text.split(/\n(?=\[…)|(?<=…\])\n/);
    const [head = "", marker = "", tail = ""] = parts;
    expect(parts).toHaveLength(3);
    expect(head.length).toBeLessThanOrEqual(200);
    expect(tail.length).toBeLessThanOrEqual(100);
    expect(head.split("\n").every((l) => /^\d{9}$/.test(l))).toBe(true);
    expect(tail.split("\n").every((l) => /^\d{9}$/.test(l))).toBe(true);
    const cut = text.length - head.length - tail.length;
    expect(marker).toBe(`[… ${cut.toLocaleString("en-US")} of ${text.length.toLocaleString("en-US")} chars cut. Full output: ref "o7k2m9q". Read more with output.read (a line range, or lines containing a word). …]`);
    expect(text.startsWith(head)).toBe(true);
    expect(text.endsWith(tail)).toBe(true);
  });

  it("cuts exactly at the limit when there is no newline", () => {
    const text = "x".repeat(1000);
    const r = excerpt(text, 300, "oaaaaaa");
    const [head, , tail] = r.text.split("\n");
    expect(head).toHaveLength(200);
    expect(tail).toHaveLength(100);
  });
});

describe("readRange / readFind", () => {
  const text = Array.from({ length: 500 }, (_, i) => (i % 100 === 99 ? `ERROR line ${String(i + 1)}` : `line ${String(i + 1)}`)).join("\n");

  it("reads a labelled range bounded by the chunk size", () => {
    const out = readRange(text, "oabcdef", 100, 20, 10_000);
    expect(out.split("\n")[0]).toBe("Lines 100–119 of 500 (output oabcdef):");
    expect(out.split("\n")[1]).toBe("ERROR line 100");
    expect(out.split("\n")).toHaveLength(21);
  });

  it("shortens a range that does not fit the chunk and labels what was returned", () => {
    const out = readRange(text, "oabcdef", 1, 400, 100);
    expect(out.length).toBeLessThanOrEqual(100 + 60);
    expect(out).toMatch(/^Lines 1–\d+ of 500 \(output oabcdef\):/);
  });

  it("a start past the end says so", () => {
    expect(readRange(text, "oabcdef", 900, 10, 1000)).toBe("Lines 900–900 of 500 (output oabcdef): nothing there; the output has 500 lines.");
  });

  it("finds numbered matching lines and says how many more", () => {
    const out = readFind(text, "oabcdef", "ERROR", 60);
    const rows = out.split("\n");
    expect(rows[0]).toMatch(/^Lines containing "ERROR" in output oabcdef \(\d+ of 5 matches\):$/);
    expect(rows[1]).toBe("100: ERROR line 100");
    expect(rows.at(-1)).toMatch(/^\(\d+ more matches; use a narrower word or read a range\.\)$/);
  });

  it("no match", () => {
    expect(readFind(text, "oabcdef", "zzz", 1000)).toBe('Lines containing "zzz" in output oabcdef (0 of 0 matches):');
  });
});
