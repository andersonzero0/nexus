import { describe, expect, it } from "vitest";
import { uuidv7 } from "../src/index.js";

describe("uuidv7", () => {
  it("has version 7 and RFC variant", () => {
    const id = uuidv7();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
  it("is time-ordered", () => {
    const a = uuidv7(1_700_000_000_000);
    const b = uuidv7(1_700_000_000_001);
    expect(a < b).toBe(true);
  });
  it("encodes the timestamp in the first 48 bits", () => {
    const ts = 1_700_000_000_123;
    const hex = uuidv7(ts).replace(/-/g, "").slice(0, 12);
    expect(parseInt(hex, 16)).toBe(ts);
  });
});
