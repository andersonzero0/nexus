import { describe, expect, it } from "vitest";
import { belongsToEnvironment, deriveBlocks, imageTag } from "../../src/features/workspace/model/graph";
import type { EnvironmentBlock } from "../../src/features/workspace/model/types";
import { agent, envDetail, environment, ids, resource, template } from "./fixtures";

const base = { agents: [], efforts: {}, environments: [], environmentDetails: {}, templates: [template], resources: [] };

describe("deriveBlocks (T039)", () => {
  it("makes agent blocks with model and effort", () => {
    const blocks = deriveBlocks({ ...base, agents: [agent(1)], efforts: { [ids.agent(1)]: "high" } });
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ key: `agent:${ids.agent(1)}`, kind: "agent", model: "model-a", effort: "high", providerLabel: "Local" });
  });

  it("an agent whose detail is not loaded yet has no effort (not a guess)", () => {
    expect(deriveBlocks({ ...base, agents: [agent(1)] })[0]).toMatchObject({ effort: null });
  });

  it("machine blocks own the resources they expose and the manual ones bound to them; the rest are standalone blocks", () => {
    const exposed = resource(1, { originKind: "environment", originId: ids.env(1), type: "desktop" });
    const manual = resource(2, { originKind: "manual", originId: ids.env(1), type: "terminal", exclusive: false });
    const other = resource(3, { originKind: "manual", originId: ids.env(2), type: "terminal" });
    const loose = resource(4, { originKind: "host", originId: null });
    const blocks = deriveBlocks({ ...base, environments: [environment(1)], resources: [exposed, manual, other, loose] });
    const env = blocks.find((b): b is EnvironmentBlock => b.kind === "environment");
    expect(env?.ports.map((p) => p.resourceId)).toEqual([exposed.id, manual.id]);
    expect(blocks.filter((b) => b.kind === "resource").map((b) => b.id)).toEqual([other.id, loose.id]);
    expect(blocks).toHaveLength(3); // 1 machine + 2 standalone resource blocks; ports are not blocks
  });

  it("mirrors the control plane rule followsEnvironment", () => {
    expect(belongsToEnvironment({ originKind: "environment", originId: "e" }, "e")).toBe(true);
    expect(belongsToEnvironment({ originKind: "manual", originId: "e" }, "e")).toBe(true);
    expect(belongsToEnvironment({ originKind: "manual", originId: "x" }, "e")).toBe(false);
    expect(belongsToEnvironment({ originKind: "host", originId: "e" }, "e")).toBe(false);
    expect(belongsToEnvironment({ originKind: "environment", originId: null }, "e")).toBe(false);
  });

  it("machine facts: OS from template name and base image, configured CPU/memory, live use", () => {
    const util = { cpuPercent: 12.34, memoryBytes: 1024 * 1024 * 900, memoryLimitBytes: 1024 * 1024 * 4096, at: "2026-11-17T12:00:00.000Z" };
    const env = deriveBlocks({ ...base, environments: [environment(1)], environmentDetails: { [ids.env(1)]: envDetail(1, { utilization: util }) } })[0] as EnvironmentBlock;
    expect(env).toMatchObject({ os: "Linux desktop (debiantrixie)", cpuCores: 2, memoryMb: 4096, cpuPercent: 12.3, memoryUsedMb: 900 });
  });

  it("null utilization is 'unavailable', never 0", () => {
    const env = deriveBlocks({ ...base, environments: [environment(1)], environmentDetails: { [ids.env(1)]: envDetail(1) } })[0] as EnvironmentBlock;
    expect(env.cpuPercent).toBeNull();
    expect(env.memoryUsedMb).toBeNull();
    expect(env.a11yLabel).toContain("use unavailable");
  });

  it("imageTag extracts the base image tag", () => {
    expect(imageTag("ghcr.io/x/baseimage-selkies:debiantrixie@sha256:abc")).toBe("debiantrixie");
    expect(imageTag("plain")).toBe("plain");
  });

  it("keys are stable and match the BlockKey pattern", () => {
    const blocks = deriveBlocks({ ...base, agents: [agent(1)], environments: [environment(1)], resources: [resource(9, { originKind: "host" })] });
    for (const b of blocks) expect(b.key).toMatch(/^(agent|env|res):[0-9a-f-]{36}$/);
  });
});
