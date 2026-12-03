import { describe, expect, it } from "vitest";
import {
  BasePromptVersionSchema, ClaimBundleSchema, ERROR_CODES, PromptLayerSizesSchema, RunPromptRecordSchema, ToolCallResponseSchema, ToolLeftOutSchema,
  toolGroupOf,
} from "../src/index.js";

const uuid = "0190a0a0-0000-7000-8000-000000000001";

describe("spec 004 prompt contracts", () => {
  it("PromptLayerSizes accepts the five layer kinds and rejects others", () => {
    const ok = PromptLayerSizesSchema.safeParse({ layers: ["base", "context", "card", "memory", "instructions"].map((kind) => ({ kind, tokens: 1 })), totalTokens: 5 });
    expect(ok.success).toBe(true);
    expect(PromptLayerSizesSchema.safeParse({ layers: [{ kind: "tools", tokens: 1 }], totalTokens: 1 }).success).toBe(false);
  });

  it("ToolLeftOut reasons", () => {
    for (const reason of ["group_not_selected", "over_budget", "pin_not_permitted", "not_usable"]) expect(ToolLeftOutSchema.safeParse({ key: "fs.read", reason }).success).toBe(true);
    expect(ToolLeftOutSchema.safeParse({ key: "fs.read", reason: "nope" }).success).toBe(false);
  });

  it("RunPromptRecord parses a full record", () => {
    const rec = {
      baseMode: "default", baseVersion: 1, layers: [{ kind: "base", tokens: 349 }], totalTokens: 349, system: "s",
      memory: [{ ref: "m1", type: "lesson", itemId: uuid }], toolsSent: ["fs.read"], toolsFound: [], aids: ["tools.find"], toolsLeftOut: [],
      reductions: [], excerptChars: 3200, reminder: null, frameRefresh: null,
    };
    expect(RunPromptRecordSchema.safeParse(rec).success).toBe(true);
    expect(RunPromptRecordSchema.safeParse({ ...rec, baseMode: "other" }).success).toBe(false);
    expect(RunPromptRecordSchema.safeParse({ ...rec, toolsFound: Array.from({ length: 9 }, (_, i) => `t${String(i)}`) }).success).toBe(false);
  });

  it("BasePromptVersion", () => {
    expect(BasePromptVersionSchema.safeParse({ version: 1, publishedAt: "2026-11-23", coreText: "c", memoryRulesText: "m", tokens: { core: 1, withMemoryRules: 2 } }).success).toBe(true);
  });

  it("a pre-004 claim bundle still parses; the new fields are optional", () => {
    const bundle = {
      execution: { id: uuid, task: "t", limits: { maxSteps: 5, maxDurationS: 60 }, transcriptVersion: 0 },
      agent: { id: uuid, name: "a", instructions: "i", memoryItems: [] },
      model: { providerKind: "scripted", modelId: "m", settings: {}, captureEnabled: false },
      tools: [], transcript: [], executionToken: "x".repeat(20), leaseTtlS: 60,
    };
    expect(ClaimBundleSchema.safeParse(bundle).success).toBe(true);
    const withNew = { ...bundle, agent: { ...bundle.agent, reminders: true }, model: { ...bundle.model, excerptChars: 3200 } };
    const parsed = ClaimBundleSchema.safeParse(withNew);
    expect(parsed.success).toBe(true);
  });

  it("ToolCallResponse: addedTools and denial code are optional", () => {
    const base = { invocationId: uuid };
    expect(ToolCallResponseSchema.safeParse({ ...base, status: "succeeded", result: { content: [{ type: "text", text: "x" }] }, truncated: false }).success).toBe(true);
    expect(ToolCallResponseSchema.safeParse({ ...base, status: "succeeded", result: { content: [] }, truncated: false, addedTools: [{ key: "k", description: "d", inputSchema: {}, kind: "global" }] }).success).toBe(true);
    expect(ToolCallResponseSchema.safeParse({ ...base, status: "denied", reason: "r" }).success).toBe(true);
    expect(ToolCallResponseSchema.safeParse({ ...base, status: "denied", reason: "r", code: "TOOL_NOT_OFFERED" }).success).toBe(true);
  });

  it("the new error codes exist", () => {
    for (const c of ["CUSTOM_BASE_EMPTY", "PROMPT_TOO_LARGE", "MEMORY_CEILING_REACHED", "MEMORY_DUPLICATE", "NOTE_TOO_LONG", "PROMPT_TEST_LIMIT", "MEMORY_DISABLED"]) {
      expect(ERROR_CODES).toContain(c);
    }
  });

  it("toolGroupOf", () => {
    expect(toolGroupOf({ key: "browser.open", kind: "resource", resourceType: "browser" })).toBe("type:browser");
    expect(toolGroupOf({ key: "memory.save", kind: "global" })).toBe("memory");
    expect(toolGroupOf({ key: "tools.find", kind: "global" })).toBe("utility");
    expect(toolGroupOf({ key: "github.search", kind: "mcp", integrationId: "i1" })).toBe("integration:i1");
  });
});

describe("owner profile (spec 004, FR-013)", () => {
  it("patch accepts partial profile fields, null clears, and rejects bad values", async () => {
    const { UserSettingsPatchSchema } = await import("../src/index.js");
    expect(UserSettingsPatchSchema.safeParse({ profile: { timezone: "America/Sao_Paulo", addressAs: "Ana", language: "Portuguese (Brazil)", units: "metric" } }).success).toBe(true);
    expect(UserSettingsPatchSchema.safeParse({ profile: { timezone: null } }).success).toBe(true);
    expect(UserSettingsPatchSchema.safeParse({ profile: { timezone: "Mars/Base" } }).success).toBe(false);
    expect(UserSettingsPatchSchema.safeParse({ profile: { addressAs: "a".repeat(81) } }).success).toBe(false);
    expect(UserSettingsPatchSchema.safeParse({ profile: { language: "l".repeat(41) } }).success).toBe(false);
    expect(UserSettingsPatchSchema.safeParse({ profile: { units: "furlongs" } }).success).toBe(false);
    expect(UserSettingsPatchSchema.safeParse({ profileTimezoneEffective: "UTC" }).success).toBe(false);
  });
});

describe("settings patch semantics", () => {
  it("a patch of one field carries only that field (missing keys are not reset to defaults)", async () => {
    const { UserSettingsPatchSchema } = await import("../src/index.js");
    expect(UserSettingsPatchSchema.parse({ profile: { units: "metric" } })).toEqual({ profile: { units: "metric" } });
    expect(UserSettingsPatchSchema.parse({ monitoring_quality: "high" })).toEqual({ monitoring_quality: "high" });
    expect(UserSettingsPatchSchema.parse({})).toEqual({});
  });
});

describe("prompt settings, preview and test contracts (spec 004, US2)", () => {
  it("settings patch ranges", async () => {
    const m = await import("../src/index.js");
    const ok = m.AgentPromptSettingsPatchSchema.safeParse({ baseMode: "custom", customText: "x", memory: { ceiling: 10 }, tools: { limitCount: 64, limitTokens: 200, pinned: ["fs.read"] }, rev: 3 });
    expect(ok.success).toBe(true);
    for (const bad of [{ memory: { ceiling: 9 } }, { memory: { ceiling: 1001 } }, { tools: { limitCount: 0 } }, { tools: { limitCount: 65 } }, { tools: { limitTokens: 199 } }, { tools: { limitTokens: 20001 } }, { tools: { pinned: Array.from({ length: 21 }, (_, i) => `t${String(i)}`) } }, { baseMode: "other" }, { unknown: 1 }]) {
      expect(m.AgentPromptSettingsPatchSchema.safeParse(bad).success).toBe(false);
    }
  });
  it("preview request caps the sample at 4000; test create takes 1–2 labelled configs", async () => {
    const m = await import("../src/index.js");
    expect(m.PromptPreviewRequestSchema.safeParse({ sampleRequest: "x".repeat(4000), override: { baseMode: "custom", customText: "t" } }).success).toBe(true);
    expect(m.PromptPreviewRequestSchema.safeParse({ sampleRequest: "x".repeat(4001) }).success).toBe(false);
    const cfg = { label: "A", baseMode: "default" };
    expect(m.PromptTestCreateSchema.safeParse({ sampleMessage: "hi", configs: [cfg] }).success).toBe(true);
    expect(m.PromptTestCreateSchema.safeParse({ sampleMessage: "hi", configs: [cfg, { ...cfg, label: "B" }] }).success).toBe(true);
    expect(m.PromptTestCreateSchema.safeParse({ sampleMessage: "hi", configs: [] }).success).toBe(false);
    expect(m.PromptTestCreateSchema.safeParse({ sampleMessage: "hi", configs: [cfg, cfg, cfg] }).success).toBe(false);
    expect(m.PromptTestCreateSchema.safeParse({ sampleMessage: "", configs: [cfg] }).success).toBe(false);
    expect(m.PromptTestCreateSchema.safeParse({ sampleMessage: "x".repeat(4001), configs: [cfg] }).success).toBe(false);
  });
  it("internal prompt-test schemas and the two allowlist routes", async () => {
    const m = await import("../src/index.js");
    expect(m.INTERNAL_ROUTE_ALLOWLIST).toContain("POST /prompt-tests/:id/claim");
    expect(m.INTERNAL_ROUTE_ALLOWLIST).toContain("POST /prompt-tests/:id/result");
    expect(m.PromptTestResultRequestSchema.safeParse({ outcome: "done", text: "t", toolCalls: [{ name: "fs.read", input: {} }], usage: { inputTokens: 1, outputTokens: 2 }, durationMs: 5 }).success).toBe(true);
    expect(m.PromptTestResultRequestSchema.safeParse({ outcome: "failed", error: { code: "TIMEOUT", message: "m" } }).success).toBe(true);
    expect(m.PromptTestResultRequestSchema.safeParse({ outcome: "failed" }).success).toBe(false);
    expect(m.PromptTestJobSchema.safeParse({ testId: "0190a0a0-0000-7000-8000-000000000001", enqueuedAt: new Date().toISOString() }).success).toBe(true);
    expect(m.PROMPT_TESTS_QUEUE).toBe("prompt-tests");
    expect(m.PROMPT_TEST_TIMEOUT_MS).toBe(60000);
  });
});

describe("resource descriptions (spec 004, FR-023)", () => {
  it("has a label and a line for every supported resource type, verbatim from contracts/prompt-layers.md §4", async () => {
    const { RESOURCE_DESCRIPTIONS, RESOURCE_TYPES } = await import("../src/index.js");
    for (const t of RESOURCE_TYPES) expect(RESOURCE_DESCRIPTIONS[t].line.length, t).toBeGreaterThan(10);
    expect(Object.keys(RESOURCE_DESCRIPTIONS).sort()).toEqual([...RESOURCE_TYPES].sort());
    expect(RESOURCE_DESCRIPTIONS).toEqual({
      desktop: { label: "desktop", line: "a graphical computer screen: take a screenshot first to see it, then click and type at positions in that image to use applications" },
      browser: { label: "browser", line: "a web browser: open pages, read them, click, type and download" },
      terminal: { label: "terminal", line: "a command line on that machine: run commands" },
      filesystem: { label: "files", line: "the files of that machine: list, read, write or delete them as your permissions allow" },
      host_filesystem: { label: "host folder", line: "a folder on the owner's own computer: read or change its files as your permissions allow" },
      host_terminal: { label: "host terminal", line: "allowed commands on the owner's own computer" },
      mcp_server: { label: "integration", line: "an external service connected by the owner: use its tools" },
    });
  });
  it("a platform aid is flagged in the catalog and is not a normal tool", async () => {
    const { TOOL_CATALOG } = await import("../src/index.js");
    const aid = TOOL_CATALOG.find((t) => t.key === "resources.list");
    expect(aid).toMatchObject({ kind: "global", platformAid: true });
    expect(TOOL_CATALOG.filter((t) => "platformAid" in t && t.platformAid).map((t) => t.key).sort()).toEqual(["output.read", "resources.list", "tools.find"]);
  });
});

describe("reminder contracts (spec 004, FR-048)", () => {
  it("platform.reminder is an execution event but never something the runtime may emit", async () => {
    const m = await import("../src/index.js");
    expect(m.EXECUTION_EVENT_TYPES).toContain("platform.reminder");
    expect(m.RuntimeEventSchema.safeParse({ type: "platform.reminder", payload: { kind: "failure", code: "X", text: "t" } }).success).toBe(false);
    const common = { id: "0192f0a2-7d6e-7c3a-8b1e-1234567890ab", executionId: "0192f0a2-7d6e-7c3a-8b1e-1234567890ac", seq: 1, at: "2026-11-16T12:00:00Z", actor: "platform" as const };
    expect(m.ExecutionEventSchema.safeParse({ ...common, type: "platform.reminder", payload: { kind: "denial", code: "APPROVAL_REJECTED", text: "t" } }).success).toBe(true);
    expect(m.ExecutionEventSchema.safeParse({ ...common, type: "platform.reminder", payload: { kind: "other", code: "X", text: "t" } }).success).toBe(false);
  });
  it("request and response shapes; the route is allowlisted", async () => {
    const m = await import("../src/index.js");
    expect(m.INTERNAL_ROUTE_ALLOWLIST).toContain("POST /executions/:id/reminder");
    expect(m.ReminderRequestSchema.safeParse({ runnerId: "r", expectedVersion: 3, stepIndex: 2 }).success).toBe(true);
    expect(m.ReminderResponseSchema.safeParse({ sent: false }).success).toBe(true);
    expect(m.ReminderResponseSchema.safeParse({ sent: true, version: 4, kind: "failure", entry: { role: "user", content: [{ type: "text", text: "Platform note: x" }] } }).success).toBe(true);
    expect(m.ReminderResponseSchema.safeParse({ sent: true, version: 4, kind: "failure" }).success).toBe(false);
  });
});
