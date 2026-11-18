import { describe, expect, it } from "vitest";
import { ApiError } from "../../src/shared/api/client";
import { deriveConnections } from "../../src/features/workspace/model/bundles";
import { capabilityHint, explainServerError, preCheckConnection } from "../../src/features/workspace/model/connection-rules";
import { deriveBlocks } from "../../src/features/workspace/model/graph";
import { agent, environment, grant, ids, resource, template } from "./fixtures";

const res = { id: ids.res(1), name: "Lab Desktop", type: "desktop", status: "available" };
const base = { agent: { id: ids.agent(1), name: "Researcher", toolKeys: ["desktop.screenshot"] }, resource: res, machineName: "Lab", existing: [], tools: [{ key: "desktop.screenshot", resourceType: "desktop" as const, kind: "resource" as const }] };

describe("preCheckConnection (T063)", () => {
  it("allows a valid pair", () => {
    expect(preCheckConnection(base)).toEqual({ ok: true });
  });

  it("a duplicate pair opens the existing connection", () => {
    const blocks = deriveBlocks({ agents: [agent(1)], efforts: {}, environments: [environment(1)], environmentDetails: {}, templates: [template], resources: [resource(1, { originId: ids.env(1) })] });
    const existing = deriveConnections({ blocks, grants: [grant(1, 1, 1, ["desktop.view"])] });
    const r = preCheckConnection({ ...base, existing });
    expect(r).toMatchObject({ ok: false, kind: "already_connected", message: "Researcher already uses Lab Desktop. Change it here." });
    if (r.ok || r.kind !== "already_connected") throw new Error("expected already_connected");
    expect(r.connection.key).toBe(existing[0]?.key);
  });

  it("a resource that is not available asks to start the machine first", () => {
    expect(preCheckConnection({ ...base, resource: { ...res, status: "unavailable" } })).toMatchObject({ ok: false, message: "Lab Desktop is unavailable. Start Lab first." });
  });

  it("an agent without a matching tool is told what to do", () => {
    const r = preCheckConnection({ ...base, agent: { ...base.agent, toolKeys: [] } });
    expect(r).toMatchObject({ ok: false, link: "agent-settings", message: "Researcher has no desktop tool. Add one in the agent's settings, then connect." });
  });

  it("when the tool keys are unknown the server decides", () => {
    expect(preCheckConnection({ ...base, agent: { id: ids.agent(1), name: "Researcher" } })).toEqual({ ok: true });
  });

  it("zero capabilities keeps confirm disabled with a hint", () => {
    expect(capabilityHint("Researcher", 0)).toBe("Choose at least one thing Researcher may do.");
    expect(capabilityHint("Researcher", 1)).toBeNull();
  });

  it("maps server errors to plain text", () => {
    const ctx = { agent: "Researcher", resource: "Lab Desktop" };
    const err = (code: ApiError["code"], extra: Partial<ConstructorParameters<typeof ApiError>[0]> = {}) => new ApiError({ status: 409, code, message: "raw server text", ...extra });
    expect(explainServerError(err("VERSION_CONFLICT"), ctx)).toContain("changed while you were editing");
    expect(explainServerError(err("RESOURCE_UNAVAILABLE"), ctx)).toContain("not available right now");
    expect(explainServerError(err("NOT_FOUND"), ctx)).toBe("Lab Desktop was removed. Nothing was changed.");
    expect(explainServerError(err("VALIDATION_FAILED", { issues: [{ path: ["capabilities"], message: "Too small" }] }), ctx)).toBe("Too small");
    expect(explainServerError(err("PERMISSION_MISSING"), ctx)).toBe("raw server text");
    expect(explainServerError(new Error("boom"), ctx)).toBe("boom");
  });
});
