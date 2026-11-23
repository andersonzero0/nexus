import { describe, expect, it } from "vitest";
import { rank, stem, tokenize, type RankCandidate } from "../../src/prompt/index.js";

const item = (ref: number, type: RankCandidate["type"], text: string, lastConfirmedAt = 1000): RankCandidate => ({ id: `id${String(ref)}`, ref, type, text, lastConfirmedAt });

describe("tokenize (R8)", () => {
  it("NFKD, strips diacritics, lowercases, splits on non-alphanumerics", () => {
    expect(tokenize("Relatório MENSAL: açúcar/café")).toEqual(["relatorio", "mensal", "acucar", "cafe"]);
  });
  it("drops one-letter tokens and en + pt stopwords", () => {
    expect(tokenize("a the and of é um para o uploading x files")).toEqual(["upload", "fil"]);
  });
  it("light stemming: -ing, -ed, -es, -s, -ção/-coes, -mente", () => {
    expect(stem("saving")).toBe("sav");
    expect(stem("saved")).toBe("sav");
    expect(stem("boxes")).toBe("box");
    expect(stem("reports")).toBe("report");
    expect(stem("informacao")).toBe("informac");
    expect(stem("informacoes")).toBe("informac");
    expect(stem("rapidamente")).toBe("rapida");
    expect(stem("bus")).toBe("bus"); // never below 3 letters
  });
});

describe("rank (BM25 k1=1.2 b=0.75)", () => {
  const notes = [
    item(1, "fact", "The invoices live in the shared Billing folder", 100),
    item(2, "lesson", "When the upload fails, retry the upload with the staging folder", 200),
    item(3, "preference", "Answer in Portuguese and keep it short", 300),
  ];
  it("ranks the note that matches the request first", () => {
    const r = rank("the upload failed again", notes);
    expect(r[0]?.item.ref).toBe(2);
    expect(r[0]?.score).toBeGreaterThan(0);
    expect(r.at(-1)?.score).toBe(0);
  });
  it("rarer words weigh more", () => {
    const r = rank("billing staging", notes);
    expect(r.filter((x) => x.score > 0).map((x) => x.item.ref).sort()).toEqual([1, 2]);
    expect(Math.abs((r.find((x) => x.item.ref === 1)?.score ?? 0) - (r.find((x) => x.item.ref === 2)?.score ?? 0))).toBeLessThan(2);
  });
  it("ties are broken by type (preference > lesson > fact), then last confirmed (newest first), then ref", () => {
    const tied = [item(5, "fact", "alpha"), item(4, "lesson", "alpha"), item(3, "preference", "alpha"), item(2, "lesson", "alpha", 5000), item(1, "lesson", "alpha", 5000)];
    expect(rank("alpha", tied).map((r) => r.item.ref)).toEqual([3, 1, 2, 4, 5]);
    expect(rank("", tied).map((r) => r.item.ref)).toEqual([3, 1, 2, 4, 5]);
  });
  it("is deterministic and does not mutate its input", () => {
    const copy = [...notes];
    expect(rank("upload", notes)).toEqual(rank("upload", notes));
    expect(notes).toEqual(copy);
  });
  it("ranks 200 items in under 5 ms (after a warm-up)", () => {
    const many = Array.from({ length: 200 }, (_, i) => item(i + 1, (["fact", "lesson", "preference"] as const)[i % 3] ?? "fact", `note ${String(i)} about ${["invoices", "uploads", "folders", "reports"][i % 4] ?? ""} and the usual routine for the team`));
    rank("upload the invoices", many);
    // best of several batches: a busy machine slows some batches, never all of them
    const runs: number[] = [];
    for (let b = 0; b < 5; b++) {
      const t0 = performance.now();
      for (let i = 0; i < 5; i++) rank("upload the invoices", many);
      runs.push((performance.now() - t0) / 5);
    }
    expect(Math.min(...runs)).toBeLessThan(5);
  });
});
