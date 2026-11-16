import { describe, expect, it } from "vitest";
import { deriveAgentStatus } from "../../src/agents/status.js";

const ok = { enabled: true, providerCredentialId: "c", modelId: "m", credential: { status: "valid" as const }, model: { available: true } };

describe("deriveAgentStatus", () => {
  it("is disabled whenever the agent is not enabled, regardless of configuration", () => {
    expect(deriveAgentStatus({ ...ok, enabled: false })).toEqual({ status: "disabled", reasons: [] });
    expect(deriveAgentStatus({ ...ok, enabled: false, credential: null })).toEqual({ status: "disabled", reasons: [] });
  });

  it("is enabled with a valid credential and an available model", () => {
    expect(deriveAgentStatus(ok)).toEqual({ status: "enabled", reasons: [] });
  });

  it("is misconfigured when the credential is missing", () => {
    expect(deriveAgentStatus({ ...ok, providerCredentialId: null, credential: null })).toEqual({ status: "misconfigured", reasons: ["provider credential missing"] });
    expect(deriveAgentStatus({ ...ok, credential: null }).status).toBe("misconfigured");
  });

  it.each([["invalid", "provider credential invalid"], ["unverified", "provider credential not verified"]] as const)("is misconfigured for a %s credential", (status, reason) => {
    expect(deriveAgentStatus({ ...ok, credential: { status } })).toEqual({ status: "misconfigured", reasons: [reason] });
  });

  it("is misconfigured when no model is chosen or the model is unavailable", () => {
    expect(deriveAgentStatus({ ...ok, modelId: null, model: null })).toEqual({ status: "misconfigured", reasons: ["model not selected"] });
    expect(deriveAgentStatus({ ...ok, model: null })).toEqual({ status: "misconfigured", reasons: ["model unavailable"] });
    expect(deriveAgentStatus({ ...ok, model: { available: false } })).toEqual({ status: "misconfigured", reasons: ["model unavailable"] });
  });

  it("collects every reason", () => {
    expect(deriveAgentStatus({ ...ok, credential: { status: "invalid" }, model: { available: false } }).reasons).toEqual(["provider credential invalid", "model unavailable"]);
  });
});
