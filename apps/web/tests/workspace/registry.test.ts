import { describe, expect, it } from "vitest";
import { CREATE_ORDER, allKinds, getKind } from "../../src/features/workspace/registry";

describe("block registry (T080)", () => {
  it("registers the three live kinds as available", () => {
    for (const k of ["agent", "environment", "resource"] as const) expect(getKind(k)?.available()).toBe(true);
  });

  it("reserves integration and host: registered, not available, with a hint", () => {
    for (const k of ["integration", "host"] as const) {
      const def = getKind(k);
      expect(def, k).toBeDefined();
      expect(def?.available()).toBe(false);
      expect(def?.unavailableHint).toMatch(/coming with/);
    }
  });

  it("labels the environment kind 'Machine' (UI) while the identifier stays environment", () => {
    expect(getKind("environment")?.label).toBe("Machine");
  });

  it("canConnectFrom filters drag-to-empty to compatible kinds: an agent may create a machine or a manual resource, never another agent", () => {
    const targets = allKinds().filter((d) => d.available() && d.canConnectFrom("agent")).map((d) => d.kind);
    expect(targets).toEqual(["environment", "resource"]);
    expect(getKind("agent")?.canConnectFrom("agent")).toBe(false);
  });

  it("every create-menu entry is registered", () => {
    for (const k of CREATE_ORDER) expect(getKind(k)).toBeDefined();
  });
});
