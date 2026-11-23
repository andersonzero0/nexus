import { describe, expect, it } from "vitest";
import { addCounters, aggregateKeyOf, compareVersions, dayIn, NAME_REJECTION_CODES, PERMISSION_DENIAL_CODES, rate, rowOf, signalsOf, ZERO_COUNTERS } from "../../src/quality/index.js";

describe("signals", () => {
  it("name rejections: the six codes, from either status", () => {
    const hits = NAME_REJECTION_CODES.filter((c) => signalsOf("denied", c).nameRejection || signalsOf("failed", c).nameRejection);
    expect(hits).toEqual([...NAME_REJECTION_CODES]);
    expect(signalsOf("denied", "TOOL_UNKNOWN")).toEqual({ nameRejection: true, permissionDenial: false });
    expect(signalsOf("failed", "RESOURCE_UNKNOWN").nameRejection).toBe(true);
    expect(signalsOf("failed", "TOOL_ERROR").nameRejection).toBe(false);
    expect(signalsOf("succeeded", null)).toEqual({ nameRejection: false, permissionDenial: false });
  });
  it("permission denials: exactly the seven codes, only when denied", () => {
    expect([...PERMISSION_DENIAL_CODES].sort()).toEqual(["APPROVAL_EXPIRED", "APPROVAL_REJECTED", "CAPABILITY_UNKNOWN", "GRANT_REVOKED", "HOST_COMMAND_NOT_ALLOWED", "NOT_AUTHORIZED", "RESTRICTION_VIOLATION"]);
    for (const c of PERMISSION_DENIAL_CODES) expect(signalsOf("denied", c)).toEqual({ nameRejection: false, permissionDenial: true });
    expect(signalsOf("denied", "RESOURCE_NOT_IN_SCOPE").permissionDenial).toBe(false);
    expect(signalsOf("failed", "NOT_AUTHORIZED").permissionDenial).toBe(false);
  });
});

describe("aggregate key", () => {
  const at = new Date("2026-11-24T01:30:00Z");
  it("uses the owner's zone for the day", () => {
    expect(dayIn(at, "America/Sao_Paulo")).toBe("2026-11-23");
    expect(dayIn(at, "UTC")).toBe("2026-11-24");
  });
  it("(agent, day, base mode, version, model); off → version 0; no run prompt → unknown/0", () => {
    const run = { baseMode: "default" as const, baseVersion: 2, modelId: "m1" };
    expect(aggregateKeyOf({ agentId: "a", endedAt: at, timezone: "UTC", run, modelId: "x" })).toEqual({ agentId: "a", day: "2026-11-24", baseMode: "default", baseVersion: 2, modelId: "m1" });
    expect(aggregateKeyOf({ agentId: "a", endedAt: at, timezone: "UTC", run: { ...run, baseMode: "off", baseVersion: 3 }, modelId: "x" }).baseVersion).toBe(0);
    expect(aggregateKeyOf({ agentId: "a", endedAt: at, timezone: "UTC", run: null, modelId: "gpt" })).toMatchObject({ baseMode: "unknown", baseVersion: 0, modelId: "gpt" });
  });
});

describe("rates", () => {
  it("rate = count / runs, null when no runs", () => {
    expect(rate(1, 4)).toEqual({ count: 1, rate: 0.25 });
    expect(rate(0, 0)).toEqual({ count: 0, rate: null });
    expect(rowOf(ZERO_COUNTERS).nameRejection.rate).toBeNull();
    expect(rowOf({ ...ZERO_COUNTERS, runs: 10, runsNameRejection: 2, labelInvented: 1 })).toMatchObject({ runs: 10, nameRejection: { count: 2, rate: 0.2 }, labels: { invented: { count: 1, rate: 0.1 } } });
  });
  it("compares the current version with the highest earlier one of the same mode", () => {
    const row = (baseMode: string, baseVersion: number, runs: number, runsNameRejection = 0) => ({ ...ZERO_COUNTERS, baseMode, baseVersion, runs, runsNameRejection });
    const rows = [row("default", 1, 10, 5), row("default", 2, 10, 3), row("default", 3, 10, 1), row("custom", 1, 99, 99)];
    const r = compareVersions(rows, { baseMode: "default", baseVersion: 3 });
    expect(r?.current.runsNameRejection).toBe(1);
    expect(r?.previousVersion).toBe(2);
    expect(r?.previous?.runsNameRejection).toBe(3);
    expect(compareVersions(rows, { baseMode: "default", baseVersion: 1 })).toMatchObject({ previous: null, previousVersion: null });
    expect(compareVersions(rows, null)).toBeNull();
    expect(addCounters(ZERO_COUNTERS, ZERO_COUNTERS)).toEqual(ZERO_COUNTERS);
  });
});
