import { Ajv } from "ajv";
import addFormats from "ajv-formats";
import {
  ClaimBundleSchema,
  EXECUTION_EVENT_TYPES,
  ExecutionEventSchema,
  ModelProviderRegistry,
  SCRIPTED_PROVIDER_SPEC,
  ToolCallResponseSchema,
  buildOpenApi,
  createModelProviderRegistry,
  responseJsonSchema,
  type ClaimBundle,
  type ModelProviderSpec,
  type RestOperation,
} from "@nexus/contracts";
import type { TestApiClient } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "../helpers/app-harness.js";
import { createAgent, loggedInClient, scriptedProvider, submit } from "../helpers/scenario.js";

let h: Harness;
let c: TestApiClient;
const ajv = new Ajv({ allErrors: true, strict: false });
addFormats.default(ajv);

beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
  c = await loggedInClient(h);
});
afterAll(async () => {
  await (h as Harness | undefined)?.stop();
});

/** Validates a real response with the JSON Schema generated for it — the same artifact served in the OpenAPI doc. */
function expectMatchesOpenApi(method: RestOperation["method"], path: string, body: unknown): void {
  const schema = responseJsonSchema(method, path);
  expect(schema, `${method} ${path} must be documented`).toBeDefined();
  const validate = ajv.compile(schema as object);
  expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
}

describe("REST responses validate against the generated OpenAPI schemas", () => {
  it("serves an OpenAPI 3.1 document covering the US1 routes (session required)", async () => {
    expect((await h.client().get("/openapi.json")).status).toBe(401);
    const r = await c.get<ReturnType<typeof buildOpenApi>>("/openapi.json");
    expect(r.status).toBe(200);
    const doc = r.body as { openapi: string; paths: Record<string, Record<string, unknown>> };
    expect(doc.openapi).toBe("3.1.0");
    for (const p of ["/providers", "/agents", "/agents/{id}/executions", "/executions/{id}/events", "/executions/{id}/cancel", "/tools"]) expect(doc.paths).toHaveProperty([p]);
  });

  it("providers, models, tools, agents, executions, steps, tool invocations, events", async () => {
    const provider = await scriptedProvider(c);
    expectMatchesOpenApi("get", "/providers", (await c.get("/providers")).body);
    expectMatchesOpenApi("post", "/providers/{id}/verify", (await c.post(`/providers/${provider.id}/verify`)).body);
    expectMatchesOpenApi("get", "/providers/{id}/models", (await c.get(`/providers/${provider.id}/models`)).body);
    expectMatchesOpenApi("get", "/tools", (await c.get("/tools")).body);

    const agent = await createAgent(c, provider);
    expectMatchesOpenApi("post", "/agents", agent);
    expectMatchesOpenApi("get", "/agents", (await c.get("/agents")).body);
    expectMatchesOpenApi("get", "/agents/{id}", (await c.get(`/agents/${agent.id}`)).body);
    expectMatchesOpenApi("get", "/agents/{id}/access", (await c.get(`/agents/${agent.id}/access`)).body);

    const id = await submit(c, agent.id);
    expectMatchesOpenApi("get", "/executions", (await c.get("/executions")).body);
    expectMatchesOpenApi("get", "/executions/{id}", (await c.get(`/executions/${id}`)).body);
    expectMatchesOpenApi("get", "/executions/{id}/events", (await c.get(`/executions/${id}/events`)).body);
    expectMatchesOpenApi("get", "/executions/{id}/steps", (await c.get(`/executions/${id}/steps`)).body);
    expectMatchesOpenApi("get", "/executions/{id}/tool-invocations", (await c.get(`/executions/${id}/tool-invocations`)).body);
    expectMatchesOpenApi("post", "/executions/{id}/cancel", (await c.post(`/executions/${id}/cancel`)).body);
  });

  it("errors are RFC 9457 problem+json with a stable code", async () => {
    const r = await c.get<{ code: string; status: number; type: string }>("/agents/00000000-0000-4000-8000-000000000000");
    expect(r.headers.get("content-type")).toContain("application/problem+json");
    expect(r.body).toMatchObject({ code: "NOT_FOUND", status: 404 });
  });
});

describe("WebSocket event catalog", () => {
  it("defines exactly the event types listed in contracts/websocket-protocol.md", () => {
    expect([...EXECUTION_EVENT_TYPES].sort()).toEqual(
      [
        "execution.state_changed", "execution.activity_changed", "execution.queued_waiting", "step.started", "model.call_started", "model.retry_scheduled",
        "model.call_completed", "model.refused", "agent.message", "tool.requested", "tool.authorized", "tool.denied", "tool.held", "tool.executing", "tool.succeeded",
        "tool.failed", "tool.outcome_unknown", "approval.requested", "approval.decided", "resource.acquired", "resource.released", "resource.in_use",
        "resource.unavailable", "resource.control_taken", "resource.control_returned", "visual.captured", "input.activity", "grant.revoked", "limit.reached",
        "execution.result", "execution.error", "warning",
        // spec 003: an owner message entered a conversation turn (additive; contracts/websocket-protocol.md)
        "conversation.message_delivered",
        // spec 004: the platform's one reminder after a failed or denied last action
        "platform.reminder",
        // image pipeline: a capture that could not be stored leaves a trace instead of vanishing
        "capture.failed",
      ].sort(),
    );
  });

  it("every event the platform actually emitted during a full run validates against ExecutionEventSchema", async () => {
    const agent = await createAgent(c, await scriptedProvider(c, "ws-prov"), { toolKeys: ["clock.now"] });
    const id = await submit(c, agent.id);
    const claim = await h.internal<ClaimBundle>("POST", `/executions/${id}/claim`, { runnerId: "r", jobKind: "start" }, h.runtimeToken);
    const tok = claim.body.executionToken;
    const step = await h.internal<{ stepId: string }>("POST", `/executions/${id}/steps`, { index: 0, modelId: "scripted-1" }, tok);
    await h.internal("POST", `/executions/${id}/tool-calls`, { idempotencyKey: `${id}:a`, stepId: step.body.stepId, toolCallId: "a", toolKey: "clock.now", input: {} }, tok);
    await h.internal("POST", `/executions/${id}/tool-calls`, { idempotencyKey: `${id}:b`, stepId: step.body.stepId, toolCallId: "b", toolKey: "browser.navigate", input: { url: "https://x.test" } }, tok);
    await h.internal("POST", `/executions/${id}/steps/${step.body.stepId}/complete`, { stopReason: "end_turn", modelIdUsed: "scripted-1", usage: { inputTokens: 5, outputTokens: 5 } }, tok);
    await h.internal("POST", `/executions/${id}/finish`, { outcome: "completed", result: "r" }, tok);
    const events = (await c.get<unknown[]>(`/executions/${id}/events`)).body;
    expect(events.length).toBeGreaterThan(10);
    for (const e of events) expect(ExecutionEventSchema.safeParse(e).success, JSON.stringify(e)).toBe(true);
  });
});

describe("internal API payloads", () => {
  it("claim bundle and tool-call responses validate against the contract schemas", async () => {
    const agent = await createAgent(c, await scriptedProvider(c, "int-prov"), { toolKeys: ["clock.now", "calculator.evaluate"] });
    const id = await submit(c, agent.id);
    const claim = await h.internal<ClaimBundle>("POST", `/executions/${id}/claim`, { runnerId: "r", jobKind: "start" }, h.runtimeToken);
    expect(ClaimBundleSchema.safeParse(claim.body).success).toBe(true);
    const tok = claim.body.executionToken;
    const step = await h.internal<{ stepId: string }>("POST", `/executions/${id}/steps`, { index: 0, modelId: "scripted-1" }, tok);
    for (const [tc, key, input] of [["ok", "calculator.evaluate", { expression: "2+2" }], ["den", "browser.navigate", { url: "https://x.test" }], ["bad", "calculator.evaluate", { expression: 5 }]] as const) {
      const r = await h.internal("POST", `/executions/${id}/tool-calls`, { idempotencyKey: `${id}:${tc}`, stepId: step.body.stepId, toolCallId: tc, toolKey: key, input }, tok);
      expect(ToolCallResponseSchema.safeParse(r.body).success, JSON.stringify(r.body)).toBe(true);
    }
  });
});

describe("ModelProvider registry (FR-009 extensibility)", () => {
  const fake = (): ModelProviderSpec => ({ kind: "fake_third", displayName: "Fake", baseUrlRequired: false, secretRequired: false, sendsDataExternally: () => false });

  it("ships Anthropic and OpenAI-compatible; a fake third adapter registers without touching either", () => {
    const reg = createModelProviderRegistry();
    expect(reg.kinds()).toEqual(["anthropic", "openai_compatible"]);
    expect(reg.get("anthropic")?.sendsDataExternally(null)).toBe(true);
    expect(reg.get("openai_compatible")?.sendsDataExternally("http://127.0.0.1:11434/v1")).toBe(false);
    expect(reg.get("openai_compatible")?.sendsDataExternally("https://api.example.com/v1")).toBe(true);
    reg.register(fake());
    expect(reg.kinds()).toEqual(["anthropic", "openai_compatible", "fake_third"]);
    expect(reg.get("anthropic")).toBeDefined();
    expect(() => reg.register(fake())).toThrowError(/already registered/);
    expect(new ModelProviderRegistry().register(SCRIPTED_PROVIDER_SPEC).kinds()).toEqual(["scripted"]);
  });

  it("the control plane accepts the third kind end-to-end: provider → agent → execution, with no agent/permission code involved", async () => {
    const provider = await scriptedProvider(c, "third-kind");
    expect(provider.kind).toBe("scripted");
    const agent = await createAgent(c, provider, { toolKeys: ["clock.now"] });
    expect(agent.status).toBe("enabled");
    expect((await c.post(`/agents/${agent.id}/executions`, { task: "x" })).status).toBe(202);
  });
});
