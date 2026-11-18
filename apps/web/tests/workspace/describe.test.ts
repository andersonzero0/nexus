import { describe, expect, it } from "vitest";
import { describeBlock, describePort } from "../../src/features/workspace/model/describe";
import { derivePort, deriveBlocks } from "../../src/features/workspace/model/graph";
import { agent, environment, ids, resource, template } from "./fixtures";

describe("describe (T041)", () => {
  it("describes a port in one plain sentence", () => {
    const p = derivePort(resource(1, { name: "Lab Desktop" }), { inUse: true });
    expect(describePort(p)).toBe("Lab Desktop — desktop, available, in use");
    expect(p.a11yLabel).toBe("Lab Desktop — desktop, available, in use");
  });

  it("mentions the user's hold and pending approvals", () => {
    expect(describePort({ name: "Files", type: "filesystem", status: "available", inUse: false, heldByUser: true, pendingApprovals: 2 })).toBe("Files — filesystem, available, held by you, 2 waiting for approval");
  });

  it("describes an agent block", () => {
    const [b] = deriveBlocks({ agents: [agent(1, { name: "Researcher" })], efforts: { [ids.agent(1)]: "medium" }, environments: [], environmentDetails: {}, templates: [], resources: [] });
    expect(b && describeBlock(b)).toBe("Researcher, agent, enabled, model model-a, effort medium");
  });

  it("describes a machine block with its facts", () => {
    const [b] = deriveBlocks({ agents: [], efforts: {}, environments: [environment(1, { name: "Lab" })], environmentDetails: {}, templates: [template], resources: [resource(1, { originId: ids.env(1) })] });
    expect(b && describeBlock(b)).toBe("Lab, machine, running, Linux desktop (debiantrixie), 2 CPU cores, 4 GB memory, use unavailable, 1 resource");
  });

  it("describes a standalone resource", () => {
    const [b] = deriveBlocks({ agents: [], efforts: {}, environments: [], environmentDetails: {}, templates: [], resources: [resource(1, { originKind: "host", name: "Notes folder", type: "filesystem" })] });
    expect(b && describeBlock(b)).toBe("Notes folder — filesystem, available");
  });
});
