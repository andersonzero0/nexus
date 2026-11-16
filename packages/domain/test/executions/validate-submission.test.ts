import { describe, expect, it } from "vitest";
import { validateSubmission, type SubmissionInput } from "../../src/executions/validate-submission.js";

const CRED = "22222222-2222-4222-8222-222222222222";
const RES = "33333333-3333-4333-8333-333333333333";

const base = (): SubmissionInput => ({
  agent: { enabled: true, providerCredentialId: CRED, modelId: "m1", toolKeys: ["clock.now"] },
  credential: { id: CRED, status: "valid" },
  model: { modelId: "m1", available: true },
  tools: [{ key: "clock.now", kind: "global", capabilityKey: null, resourceType: null }],
  resources: [],
  grants: [],
  resourceScope: undefined,
});

describe("validateSubmission", () => {
  it("accepts an enabled agent with a valid credential, available model and only global tools", () => {
    expect(validateSubmission(base())).toEqual({ ok: true });
  });

  it("rejects a disabled agent with AGENT_DISABLED", () => {
    const input = base();
    input.agent.enabled = false;
    expect(validateSubmission(input)).toMatchObject({ ok: false, code: "AGENT_DISABLED" });
  });

  it("rejects a missing credential with PROVIDER_CREDENTIAL_MISSING (US1-AS5)", () => {
    const none = { ...base(), credential: null };
    expect(validateSubmission(none)).toMatchObject({ ok: false, code: "PROVIDER_CREDENTIAL_MISSING" });
    const input = base();
    input.agent.providerCredentialId = null;
    expect(validateSubmission({ ...input, credential: null })).toMatchObject({ ok: false, code: "PROVIDER_CREDENTIAL_MISSING" });
  });

  it.each(["invalid", "unverified"] as const)("rejects a %s credential with AGENT_MISCONFIGURED", (status) => {
    const input: SubmissionInput = { ...base(), credential: { id: CRED, status } };
    expect(validateSubmission(input)).toMatchObject({ ok: false, code: "AGENT_MISCONFIGURED" });
  });

  it("rejects a missing or unavailable model with MODEL_UNAVAILABLE", () => {
    expect(validateSubmission({ ...base(), model: null })).toMatchObject({ ok: false, code: "MODEL_UNAVAILABLE" });
    expect(validateSubmission({ ...base(), model: { modelId: "m1", available: false } })).toMatchObject({ ok: false, code: "MODEL_UNAVAILABLE" });
  });

  it("rejects an agent with no model selected as AGENT_MISCONFIGURED", () => {
    const input = base();
    input.agent.modelId = null;
    expect(validateSubmission({ ...input, model: null })).toMatchObject({ ok: false, code: "AGENT_MISCONFIGURED" });
  });

  describe("resource tools need a covering grant (FR-012)", () => {
    const withTool = (): SubmissionInput => ({
      ...base(),
      agent: { ...base().agent, toolKeys: ["clock.now", "browser.navigate"] },
      tools: [
        { key: "clock.now", kind: "global", capabilityKey: null, resourceType: null },
        { key: "browser.navigate", kind: "resource", capabilityKey: "browser.navigate", resourceType: "browser" },
      ],
    });

    it("rejects with PERMISSION_MISSING listing tool -> missing capability when there is no grant", () => {
      const res = validateSubmission(withTool());
      expect(res).toMatchObject({ ok: false, code: "PERMISSION_MISSING" });
      if (!res.ok) expect(res.context).toEqual({ missing: [{ tool: "browser.navigate", capability: "browser.navigate" }] });
    });

    it("accepts when an active grant on a browser resource covers the capability", () => {
      const input = { ...withTool(), resources: [{ id: RES, type: "browser" as const }], grants: [{ resourceId: RES, capabilities: ["browser.navigate"] }] };
      expect(validateSubmission(input)).toEqual({ ok: true });
    });

    it("rejects when the grant covers a different capability", () => {
      const input = { ...withTool(), resources: [{ id: RES, type: "browser" as const }], grants: [{ resourceId: RES, capabilities: ["browser.read"] }] };
      expect(validateSubmission(input)).toMatchObject({ ok: false, code: "PERMISSION_MISSING" });
    });

    it("ignores grants on resources outside an explicit resourceScope", () => {
      const input = { ...withTool(), resources: [{ id: RES, type: "browser" as const }], grants: [{ resourceId: RES, capabilities: ["browser.navigate"] }], resourceScope: [] };
      expect(validateSubmission(input)).toMatchObject({ ok: false, code: "PERMISSION_MISSING" });
    });
  });
});
