import { describe, expect, it } from "vitest";
import { ANNOTATION_COLORS, emptyArrangement, parseArrangement, parseSelection, serializeArrangement, type Annotation, type Arrangement } from "../../src/features/workspace/model/arrangement-schema";

const UUID = "0192f0a2-7d6e-7c3a-8b1e-1234567890ab";
const valid = (): Arrangement => ({ ...emptyArrangement(new Date("2026-01-01T00:00:00Z")), blocks: { [`agent:${UUID}`]: { x: 10, y: -20.5 } } });
const withPatch = (patch: Record<string, unknown>) => ({ ...valid(), ...patch });

describe("ArrangementSchema (T037)", () => {
  it("accepts a valid document and applies defaults", () => {
    const rest: Record<string, unknown> = { ...valid() };
    delete rest["annotationsHidden"];
    delete rest["panelWidth"];
    const r = parseArrangement(rest);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value).toMatchObject({ annotationsHidden: false, panelWidth: 480 });
  });

  it.each([
    ["zoom below 0.1", withPatch({ viewport: { x: 0, y: 0, zoom: 0.05 } })],
    ["zoom above 2", withPatch({ viewport: { x: 0, y: 0, zoom: 2.5 } })],
    ["non-finite viewport", withPatch({ viewport: { x: Number.POSITIVE_INFINITY, y: 0, zoom: 1 } })],
    ["NaN position", withPatch({ blocks: { [`env:${UUID}`]: { x: Number.NaN, y: 0 } } })],
    ["bad block key", withPatch({ blocks: { "agent:not-a-uuid": { x: 0, y: 0 } } })],
    ["unknown block kind", withPatch({ blocks: { [`host:${UUID}`]: { x: 0, y: 0 } } })],
    ["panelWidth too small", withPatch({ panelWidth: 100 })],
    ["panelWidth too large", withPatch({ panelWidth: 1300 })],
    ["wrong version", withPatch({ version: 2 })],
    ["bad updatedAt", withPatch({ updatedAt: "yesterday" })],
  ])("rejects %s", (_n, doc) => {
    expect(parseArrangement(doc).ok).toBe(false);
  });

  it("rejects more than 2 000 blocks and more than 500 annotations", () => {
    const blocks: Record<string, { x: number; y: number }> = {};
    for (let i = 0; i < 2001; i++) blocks[`res:${i.toString(16).padStart(8, "0")}-0000-0000-0000-000000000000`] = { x: i, y: i };
    expect(parseArrangement(withPatch({ blocks })).ok).toBe(false);
    const note = (i: number): Annotation => ({ kind: "note", id: crypto.randomUUID(), x: i, y: 0, z: i, color: "paper", w: 120, h: 80, text: "" });
    expect(parseArrangement(withPatch({ annotations: Array.from({ length: 501 }, (_, i) => note(i)) })).ok).toBe(false);
    expect(parseArrangement(withPatch({ annotations: Array.from({ length: 500 }, (_, i) => note(i)) })).ok).toBe(true);
  });

  it("enforces annotation minimums and text caps", () => {
    const base = { id: UUID, x: 0, y: 0, z: 0, color: "sun" };
    const bad = [
      { ...base, kind: "note", w: 100, h: 80, text: "" },
      { ...base, kind: "note", w: 120, h: 80, text: "x".repeat(4001) },
      { ...base, kind: "text", w: 30, text: "", size: "m" },
      { ...base, kind: "rect", w: 40, h: 30, style: "solid" },
      { ...base, kind: "group", w: 200, h: 100, label: "" },
      { ...base, kind: "group", w: 200, h: 140, label: "x".repeat(81) },
      { ...base, kind: "note", w: 120, h: 80, text: "", color: "purple" },
    ];
    for (const a of bad) expect(parseArrangement(withPatch({ annotations: [a] })).ok, JSON.stringify(a)).toBe(false);
  });

  it("round-trips any valid arrangement (randomized)", () => {
    let seed = 42;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
    const num = () => Math.round((rnd() - 0.5) * 20000) / 8;
    const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)] as T;
    for (let n = 0; n < 200; n++) {
      const blocks: Arrangement["blocks"] = {};
      for (let i = 0; i < Math.floor(rnd() * 20); i++) blocks[`${pick(["agent", "env", "res"])}:${crypto.randomUUID()}`] = { x: num(), y: num() };
      const annotations: Annotation[] = [];
      for (let i = 0; i < Math.floor(rnd() * 8); i++) {
        const base = { id: crypto.randomUUID(), x: num(), y: num(), z: i, color: pick(ANNOTATION_COLORS) };
        annotations.push(pick<Annotation>([
          { ...base, kind: "note", w: 120 + rnd() * 100, h: 80 + rnd() * 100, text: "hello ✓ \n\"quoted\"" },
          { ...base, kind: "text", w: 40 + rnd() * 100, text: "t", size: pick(["s", "m", "l"] as const) },
          { ...base, kind: "rect", w: 40 + rnd() * 100, h: 40 + rnd() * 100, style: pick(["solid", "dashed"] as const) },
          { ...base, kind: "arrow", x2: num(), y2: num(), head: pick(["end", "both", "none"] as const) },
          { ...base, kind: "group", w: 200 + rnd() * 100, h: 140 + rnd() * 100, label: "g" },
        ]));
      }
      const a: Arrangement = { version: 1, viewport: { x: num(), y: num(), zoom: 0.1 + rnd() * 1.9 }, blocks, annotations, annotationsHidden: rnd() > 0.5, panelWidth: 320 + rnd() * 880, updatedAt: new Date(1_700_000_000_000 + n * 1000).toISOString() };
      const r = parseArrangement(JSON.parse(serializeArrangement(a)));
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.value).toEqual(a);
    }
  });
});

describe("SelectionSchema (T037)", () => {
  const key = `agent:${UUID}`;
  it("accepts keys and annotation ids", () => {
    expect(parseSelection({ version: 1, selected: [key, UUID] }).selected).toEqual([key, UUID]);
  });
  it.each([
    ["more than 200 items", { version: 1, selected: Array.from({ length: 201 }, () => key) }],
    ["unknown key format", { version: 1, selected: ["server:abc"] }],
    ["other version", { version: 2, selected: [] }],
    ["not an object", "nope"],
    ["null", null],
  ])("falls back to an empty selection for %s", (_n, raw) => {
    expect(parseSelection(raw)).toEqual({ version: 1, selected: [] });
  });
  it("drops keys of entities that no longer exist", () => {
    const gone = `env:${UUID.replace("0192", "0193")}`;
    expect(parseSelection({ version: 1, selected: [key, gone] }, (k) => k === key).selected).toEqual([key]);
  });
});
