import { describe, expect, it } from "vitest";
import { pickScreenMachines, screenLayout } from "../../src/features/workspace/model/screen-view";
import type { Block, EnvironmentBlock } from "../../src/features/workspace/model/types";
import type { Connection } from "../../src/features/workspace/model/bundles";

const desktop = { resourceId: "r-desk", type: "desktop", name: "Desktop", status: "available", exclusive: true, inUse: false, heldByUser: false };
const machine = (id: string, over: Partial<EnvironmentBlock> = {}): EnvironmentBlock => ({ kind: "environment", id, key: `env:${id}`, name: id, status: "running", ports: [desktop], ...over }) as unknown as EnvironmentBlock;
const conn = (agentId: string, environmentId: string): Connection => ({ key: `c:${agentId}:${environmentId}`, agentId, target: { kind: "environment", environmentId } }) as unknown as Connection;
const resConn = (agentId: string): Connection => ({ key: "r", agentId, target: { kind: "resource", resourceId: "x" } }) as unknown as Connection;

describe("pickScreenMachines", () => {
  const blocks: Block[] = [machine("m1"), machine("m2", { status: "stopped" }), machine("m3", { ports: [] }), machine("m4")];
  it("keeps running machines with a desktop that this agent is connected to", () => {
    const r = pickScreenMachines(blocks, [conn("a1", "m1"), conn("a1", "m2"), conn("a1", "m3"), conn("a2", "m4"), resConn("a1")], "a1");
    expect(r.map((m) => m.id)).toEqual(["m1"]);
  });
  it("is empty when the agent has no machine", () => {
    expect(pickScreenMachines(blocks, [], "a1")).toEqual([]);
  });
});

describe("screenLayout", () => {
  it("stacks in a narrow panel, splits in a wide one, and maximized wins", () => {
    expect(screenLayout(600, false)).toBe("stacked");
    expect(screenLayout(720, false)).toBe("split");
    expect(screenLayout(400, true)).toBe("maximized");
  });
});
