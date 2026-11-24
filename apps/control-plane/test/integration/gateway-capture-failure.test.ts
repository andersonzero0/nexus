import type { ToolCallResponse } from "@nexus/contracts";
import { seedDesktopAndBrowserGrants, seedRunningDesktopEnvironment, type TestApiClient } from "@nexus/testkit";
import { Logger } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { textResult, type ResourceAdapter } from "../../src/modules/adapters/adapter.js";
import { CRYPTO, type CryptoService } from "../../src/infra/crypto/crypto.service.js";
import { ADAPTER_REGISTRY } from "../../src/modules/gateway/gateway.service.js";
import type { AdapterRegistry } from "../../src/modules/adapters/adapter.js";
import { startHarness, type Harness } from "../helpers/app-harness.js";
import { claimAndStartStep, createAgent, loggedInClient, scriptedProvider, submit } from "../helpers/scenario.js";

let h: Harness;
let c: TestApiClient;
let call: (id: string, tool: string, input: unknown) => Promise<{ status: number; body: ToolCallResponse }>;
let events: () => Promise<Array<{ type: string; payload: Record<string, unknown> }>>;
let executionId: string;

/** A browser adapter whose action works but whose after-action capture throws. */
const failingCapture: ResourceAdapter = {
  type: "browser",
  toolKeys: ["browser.navigate"],
  execute: () => Promise.resolve(textResult("Navigated to http://allowed.example/")),
  capture: () => Promise.reject(new Error("CDP session is gone")),
  health: () => Promise.resolve({ status: "available" }),
} as unknown as ResourceAdapter;

beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
  c = await loggedInClient(h);
  const crypto = h.app.get<CryptoService>(CRYPTO);
  const env = await seedRunningDesktopEnvironment(h.sql, { name: "fake-env", secrets: { envAgentToken: "t" }, seal: (p) => crypto.encrypt(p) });
  const provider = await scriptedProvider(c);
  const agent = await createAgent(c, provider, { toolKeys: ["browser.navigate", "clock.now"] });
  await seedDesktopAndBrowserGrants(h.sql, { ownerId: env.ownerId, agentId: agent.id, desktopResourceId: env.desktop.id, browserResourceId: env.browser.id, restrictions: { urlAllow: ["allowed.example"], allowInternal: true } });
  executionId = await submit(c, agent.id);
  const { bundle, stepId } = await claimAndStartStep(h, executionId);
  call = (id, tool, input) => h.internal<ToolCallResponse>("POST", `/executions/${executionId}/tool-calls`, { idempotencyKey: `${executionId}:${id}`, stepId, toolCallId: id, toolKey: tool, input }, bundle.executionToken);
  events = async () => (await c.get<never[]>(`/executions/${executionId}/events`)).body;
  const registry = h.app.get<AdapterRegistry>(ADAPTER_REGISTRY);
  const real = registry.forTool.bind(registry);
  vi.spyOn(registry, "forTool").mockImplementation((key: string) => (key === "browser.navigate" ? failingCapture : real(key)));
}, 120_000);
afterAll(async () => {
  vi.restoreAllMocks();
  await (h as Harness | undefined)?.stop();
});

describe("gateway: a failing after-action capture", () => {
  it("does not fail the tool call and leaves a trace", async () => {
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const r = await call("cf1", "browser.navigate", { url: "http://allowed.example/" });
    expect(warn.mock.calls.some((args) => JSON.stringify(args).includes("CDP session is gone"))).toBe(true);
    expect(r.body).toMatchObject({ status: "succeeded" });
    const rows = await h.sql.query("SELECT id FROM nexus.visual_captures WHERE execution_id = $1", [executionId]);
    expect(rows.rows).toHaveLength(0);
    const trace = (await events()).find((e) => e.type === "capture.failed");
    expect(trace?.payload["error"]).toContain("CDP session is gone");
  }, 60_000);
});
