import { describe, expect, it } from "vitest";
import {
  CAPABILITY_CATALOG, TOOL_CATALOG, ClientFrameSchema, ServerFrameSchema, ExecutionEventSchema,
  EXECUTION_EVENT_TYPES, DEFAULT_USER_SETTINGS, ProblemSchema, PaginationQuerySchema, getCapability,
} from "../src/index.js";

describe("catalogs", () => {
  it("has the 15 capabilities from the contract", () => {
    expect(CAPABILITY_CATALOG).toHaveLength(15);
    expect(new Set(CAPABILITY_CATALOG.map((c) => c.key)).size).toBe(15);
  });
  it("host write/command and deletes require approval by default", () => {
    for (const k of ["host_fs.write", "host_fs.delete", "host_terminal.exec", "fs.delete", "browser.download"]) {
      expect(getCapability(k)?.defaultRequiresApproval).toBe(true);
    }
    expect(getCapability("browser.navigate")?.defaultRequiresApproval).toBe(false);
  });
  it("every resource tool maps to an existing capability of its resource type", () => {
    for (const t of TOOL_CATALOG) {
      if (t.kind === "global") { expect(t.capability).toBeNull(); continue; }
      const cap = getCapability(t.capability);
      expect(cap, t.key).toBeDefined();
      expect(cap?.resourceType, t.key).toBe(t.resourceType);
    }
  });
  it("tool keys are unique and sensitive params are JSON pointers", () => {
    expect(new Set(TOOL_CATALOG.map((t) => t.key)).size).toBe(TOOL_CATALOG.length);
    for (const t of TOOL_CATALOG) for (const p of t.sensitiveParams) expect(p.startsWith("/")).toBe(true);
  });
  it("has no tool able to change permissions, policies, credentials or agents (FR-037)", () => {
    for (const t of TOOL_CATALOG) expect(t.key).not.toMatch(/grant|permission|policy|credential|agent\./);
  });
});

describe("settings defaults (quoted from data-model)", () => {
  it("matches", () => {
    expect(DEFAULT_USER_SETTINGS).toEqual({
      monitoring_quality: "balanced",
      resource_wait_limit_s: 600,
      approval_expiry_s: null,
      retention_execution_days: null,
      retention_visual_days: 30,
      retention_model_capture_days: 30,
      model_capture_enabled: true,
      // spec 004: the owner profile is empty by default
      profile: { addressAs: null, language: null, timezone: null, units: null },
      profileTimezoneEffective: "UTC",
    });
  });
});

describe("problem+json and pagination", () => {
  it("accepts a valid problem and rejects unknown codes", () => {
    const ok = { type: "about:blank", title: "x", status: 422, code: "PERMISSION_MISSING", detail: "d" };
    expect(ProblemSchema.safeParse(ok).success).toBe(true);
    expect(ProblemSchema.safeParse({ ...ok, code: "NOPE" }).success).toBe(false);
  });
  it("coerces and bounds pagination", () => {
    expect(PaginationQuerySchema.parse({ limit: "10" }).limit).toBe(10);
    expect(PaginationQuerySchema.safeParse({ limit: 1000 }).success).toBe(false);
  });
});

describe("websocket frames", () => {
  const id = "0192f0a2-7d6e-7c3a-8b1e-1234567890ab";
  it("parses client frames and rejects bad topics", () => {
    expect(ClientFrameSchema.safeParse({ op: "subscribe", id: "1", topic: `execution:${id}`, afterSeq: 4 }).success).toBe(true);
    expect(ClientFrameSchema.safeParse({ op: "subscribe", id: "1", topic: "executions" }).success).toBe(true);
    expect(ClientFrameSchema.safeParse({ op: "subscribe", id: "1", topic: "bogus" }).success).toBe(false);
    expect(ClientFrameSchema.safeParse({ op: "subscribe", id: "1", topic: "execution:not-a-uuid" }).success).toBe(false);
  });
  it("parses server frames", () => {
    expect(ServerFrameSchema.safeParse({ op: "backfill_complete", topic: `execution:${id}`, lastSeq: 3 }).success).toBe(true);
    expect(ServerFrameSchema.safeParse({ op: "pong", id: "1" }).success).toBe(true);
  });
});

describe("execution events", () => {
  const common = {
    id: "0192f0a2-7d6e-7c3a-8b1e-1234567890ab", executionId: "0192f0a2-7d6e-7c3a-8b1e-1234567890ac",
    seq: 1, at: "2026-11-16T12:00:00Z", actor: "platform" as const,
  };
  it("covers every event type from the protocol", () => {
    expect(EXECUTION_EVENT_TYPES).toHaveLength(35); // spec 004 adds platform.reminder; image pipeline adds capture.failed
    expect(EXECUTION_EVENT_TYPES).toContain("tool.outcome_unknown");
  });
  it("validates a state change and rejects a wrong payload", () => {
    const good = { ...common, type: "execution.state_changed", payload: { from: "queued", to: "initializing", activity: "idle" } };
    expect(ExecutionEventSchema.safeParse(good).success).toBe(true);
    expect(ExecutionEventSchema.safeParse({ ...good, payload: { from: "queued", to: "bogus", activity: "idle" } }).success).toBe(false);
  });
  it("keeps tool.requested separate from tool.succeeded (Principle VIII)", () => {
    const req = { ...common, type: "tool.requested", payload: { toolKey: "clock.now", paramsMasked: {} } };
    expect(ExecutionEventSchema.safeParse(req).success).toBe(true);
    expect(ExecutionEventSchema.safeParse({ ...req, type: "tool.succeeded" }).success).toBe(false);
  });
});
