import { describe, expect, it } from "vitest";
import { diffAgentSnapshots, type SnapshotView } from "../../src/conversations/agent-change.js";

const base: SnapshotView = {
  modelId: "m1", providerKind: "scripted", providerCredentialId: "c1", instructionsSha256: "aaa", toolKeys: ["clock.now", "calculator.evaluate"],
  limits: { maxSteps: 50, maxDurationS: 1800, maxSpendUsd: null }, agentVersion: 1, grantsDigest: "g1",
};

describe("diffAgentSnapshots", () => {
  it("finds nothing when nothing changed (tool order is irrelevant)", () => {
    expect(diffAgentSnapshots(base, { ...base, toolKeys: ["calculator.evaluate", "clock.now"] })).toEqual([]);
  });
  it("detects each aspect", () => {
    expect(diffAgentSnapshots(base, { ...base, agentVersion: 2, instructionsSha256: "bbb" })).toEqual(["instructions"]);
    expect(diffAgentSnapshots(base, { ...base, modelId: "m2" })).toEqual(["model"]);
    expect(diffAgentSnapshots(base, { ...base, providerCredentialId: "c2" })).toEqual(["provider"]);
    expect(diffAgentSnapshots(base, { ...base, providerKind: "ollama" })).toEqual(["provider"]);
    expect(diffAgentSnapshots(base, { ...base, toolKeys: ["clock.now"] })).toEqual(["tools"]);
    expect(diffAgentSnapshots(base, { ...base, limits: { maxSteps: 10, maxDurationS: 1800, maxSpendUsd: null } })).toEqual(["limits"]);
  });
  it("detects a grants change through the digest, without a version bump (F5)", () => {
    expect(diffAgentSnapshots(base, { ...base, grantsDigest: "g2" })).toEqual(["grants"]);
  });
  it("reports several aspects in a stable order", () => {
    expect(diffAgentSnapshots(base, { ...base, instructionsSha256: "z", grantsDigest: "g9", modelId: "m3" })).toEqual(["instructions", "model", "grants"]);
  });
  it("detects a prompt-settings change through the digest, only when both snapshots have one (spec 004)", () => {
    const a = { ...base, promptDigest: "p1" };
    expect(diffAgentSnapshots(a, { ...a, promptDigest: "p2" })).toEqual(["prompt"]);
    expect(diffAgentSnapshots(a, a)).toEqual([]);
    expect(diffAgentSnapshots(base, { ...base, promptDigest: "p2" })).toEqual([]);
    expect(diffAgentSnapshots(a, { ...base, grantsDigest: "g2", promptDigest: "p9" })).toEqual(["grants", "prompt"]);
  });
  it("never exposes values: the result is only aspect names", () => {
    expect(JSON.stringify(diffAgentSnapshots(base, { ...base, instructionsSha256: "secret-ish" }))).not.toContain("secret-ish");
  });
  it("an unknown past (snapshot without agentVersion or grantsDigest) produces no aspects", () => {
    const old = Object.fromEntries(Object.entries(base).filter(([k]) => k !== "agentVersion" && k !== "grantsDigest")) as unknown as typeof base;
    expect(diffAgentSnapshots(old, { ...base, instructionsSha256: "bbb" })).toEqual([]);
    expect(diffAgentSnapshots(base, old)).toEqual([]);
  });
});
