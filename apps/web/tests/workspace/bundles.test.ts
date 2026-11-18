import type { ApprovalPolicy } from "@nexus/contracts";
import { describe, expect, it } from "vitest";
import { connectionKeyForMachine, connectionKeyForResource, connectionLabel, deriveConnections, requiresApproval } from "../../src/features/workspace/model/bundles";
import { deriveBlocks } from "../../src/features/workspace/model/graph";
import { agent, environment, grant, ids, resource, template } from "./fixtures";

const desktop = resource(1, { type: "desktop", originId: ids.env(1), name: "Desktop" });
const browser = resource(2, { type: "browser", originId: ids.env(1), name: "Browser" });
const files = resource(3, { type: "filesystem", originKind: "host", originId: null, name: "Notes", exclusive: false });
const blocks = deriveBlocks({ agents: [agent(1, { name: "Researcher" }), agent(2)], efforts: {}, environments: [environment(1, { name: "Lab" })], environmentDetails: {}, templates: [template], resources: [desktop, browser, files] });
const names = { [ids.agent(1)]: "Researcher" };

describe("deriveConnections (T062)", () => {
  it("bundles all active grants of one agent on one machine into ONE connection with 1–n members", () => {
    const [c, ...rest] = deriveConnections({ blocks, agentNames: names, grants: [grant(1, 1, 1, ["desktop.view", "desktop.input"]), grant(2, 1, 2, ["browser.read"])] });
    expect(rest).toHaveLength(0);
    expect(c?.key).toBe(connectionKeyForMachine(ids.agent(1), ids.env(1)));
    expect(c?.members.map((m) => m.resourceId)).toEqual([desktop.id, browser.id]);
    expect(c?.target).toEqual({ kind: "environment", environmentId: ids.env(1) });
    expect(c?.sourceKey).toBe(`agent:${ids.agent(1)}`);
    expect(c?.targetKey).toBe(`env:${ids.env(1)}`);
    expect(c?.label).toBe("Screen: see, use · Browser: read");
  });

  it("a standalone resource is its own connection keyed by agent and resource", () => {
    const [c] = deriveConnections({ blocks, agentNames: names, grants: [grant(1, 1, 3, ["fs.read"])] });
    expect(c?.key).toBe(connectionKeyForResource(ids.agent(1), files.id));
    expect(c?.target).toEqual({ kind: "resource", resourceId: files.id });
    expect(c?.members).toHaveLength(1);
    expect(c?.label).toBe("read");
  });

  it("the union of members equals the active grants: each grant in exactly one connection, no client-only connection", () => {
    const grants = [grant(1, 1, 1, ["desktop.view"]), grant(2, 1, 2, ["browser.read"]), grant(3, 2, 1, ["desktop.view"]), grant(4, 1, 3, ["fs.read"])];
    const ids_ = deriveConnections({ blocks, grants }).flatMap((c) => c.members.map((m) => m.grantId)).sort();
    expect(ids_).toEqual(grants.map((g) => g.id).sort());
  });

  it("a PATCH that returns a new grant id keeps the connection key", () => {
    const before = deriveConnections({ blocks, grants: [grant(1, 1, 1, ["desktop.view"])] })[0];
    const after = deriveConnections({ blocks, grants: [grant(9, 1, 1, ["desktop.view", "desktop.input"])] })[0];
    expect(after?.key).toBe(before?.key);
    expect(after?.members[0]?.grantId).not.toBe(before?.members[0]?.grantId);
  });

  it("ignores revoked grants, tool grants, and grants on resources that are gone", () => {
    const grants = [grant(1, 1, 1, ["desktop.view"], { revokedAt: "2026-11-17T13:00:00.000Z" }), grant(2, 1, 1, ["desktop.view"], { targetKind: "tool", resourceId: null, toolId: ids.tpl }), grant(3, 1, 99, ["desktop.view"])];
    expect(deriveConnections({ blocks, grants })).toEqual([]);
  });

  it("states: active, partly_unavailable, unavailable, busy", () => {
    const withStatus = (s: Record<number, "available" | "unavailable">) => deriveBlocks({ agents: [agent(1)], efforts: {}, environments: [environment(1)], environmentDetails: {}, templates: [template], resources: [resource(1, { originId: ids.env(1), status: s[1] ?? "available" }), resource(2, { type: "browser", originId: ids.env(1), status: s[2] ?? "available" })] });
    const grants = [grant(1, 1, 1, ["desktop.view"]), grant(2, 1, 2, ["browser.read"])];
    expect(deriveConnections({ blocks: withStatus({}), grants })[0]?.state).toBe("active");
    expect(deriveConnections({ blocks: withStatus({ 2: "unavailable" }), grants })[0]?.state).toBe("partly_unavailable");
    expect(deriveConnections({ blocks: withStatus({ 1: "unavailable", 2: "unavailable" }), grants })[0]?.state).toBe("unavailable");
    expect(deriveConnections({ blocks: withStatus({}), grants, busy: new Set([ids.res(1)]) })[0]?.state).toBe("busy");
  });

  it("asksApproval comes from effective policies (resource-specific > type-wide > catalog default)", () => {
    const policy = (over: Partial<ApprovalPolicy>): ApprovalPolicy => ({ id: ids.tpl, resourceType: "desktop", resourceId: null, capabilityKey: "desktop.input", requiresApproval: true, expiryS: null, isDefault: false, ...over });
    const g = [grant(1, 1, 1, ["desktop.view", "desktop.input"])];
    expect(deriveConnections({ blocks, grants: g, policies: [policy({})] })[0]?.asksApproval).toBe(true);
    expect(deriveConnections({ blocks, grants: g, policies: [policy({ requiresApproval: false }), ] })[0]?.asksApproval).toBe(false);
    expect(requiresApproval([policy({ requiresApproval: true }), policy({ resourceId: desktop.id, resourceType: null, requiresApproval: false })], desktop.id, "desktop", "desktop.input")).toBe(false);
  });

  it("the label is truncated with +n and the sentence names agent, machine and capabilities", () => {
    const members = ["desktop", "browser", "terminal", "filesystem"].map((type, i) => ({ grantId: String(i), resourceId: String(i), resourceType: type, resourceName: type, resourceStatus: "available", capabilities: ["x.read", "x.write", "x.delete"], restrictions: {} }));
    expect(connectionLabel(members, true)).toMatch(/\+\d$/);
    const [c] = deriveConnections({ blocks, agentNames: names, grants: [grant(1, 1, 1, ["desktop.view", "desktop.input"]), grant(2, 1, 2, ["browser.read"])] });
    expect(c?.a11yLabel).toBe("Researcher can use Lab: screen (see, use), browser (read)");
  });
});
