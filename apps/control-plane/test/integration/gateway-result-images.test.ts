import type { ToolCallResponse } from "@nexus/contracts";
import { seedDesktopAndBrowserGrants, seedRunningDesktopEnvironment, type TestApiClient } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AdapterRegistry, ResourceAdapter } from "../../src/modules/adapters/adapter.js";
import { CRYPTO, type CryptoService } from "../../src/infra/crypto/crypto.service.js";
import { ADAPTER_REGISTRY } from "../../src/modules/gateway/gateway.service.js";
import { startHarness, type Harness } from "../helpers/app-harness.js";
import { claimAndStartStep, createAgent, loggedInClient, scriptedProvider, submit } from "../helpers/scenario.js";

const PNG_1X1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

let h: Harness;
let c: TestApiClient;
let call: (id: string, tool: string, input: unknown) => Promise<{ status: number; body: ToolCallResponse }>;
let events: () => Promise<Array<{ id: string; type: string; seq: number; toolInvocationId?: string; visualCaptureId?: string }>>;
let executionId: string;
const secondShot = vi.fn();

/** A browser adapter whose screenshot already returns the image; a second photo (capture) must never be taken for it. */
const screenshotAdapter = {
  type: "browser",
  toolKeys: ["browser.screenshot"],
  execute: () => Promise.resolve({ ok: true, content: [{ type: "image", mediaType: "image/png", dataBase64: PNG_1X1 }], display: { width: 1, height: 1 }, truncated: false }),
  capture: secondShot,
  health: () => Promise.resolve({ status: "available" }),
} as unknown as ResourceAdapter;

beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
  c = await loggedInClient(h);
  const crypto = h.app.get<CryptoService>(CRYPTO);
  const env = await seedRunningDesktopEnvironment(h.sql, { name: "fake-env", secrets: { envAgentToken: "t" }, seal: (p) => crypto.encrypt(p) });
  const provider = await scriptedProvider(c);
  const agent = await createAgent(c, provider, { toolKeys: ["browser.screenshot", "clock.now"] });
  await seedDesktopAndBrowserGrants(h.sql, { ownerId: env.ownerId, agentId: agent.id, desktopResourceId: env.desktop.id, browserResourceId: env.browser.id, restrictions: {} });
  executionId = await submit(c, agent.id);
  const { bundle, stepId } = await claimAndStartStep(h, executionId);
  call = (id, tool, input) => h.internal<ToolCallResponse>("POST", `/executions/${executionId}/tool-calls`, { idempotencyKey: `${executionId}:${id}`, stepId, toolCallId: id, toolKey: tool, input }, bundle.executionToken);
  events = async () => (await c.get<never[]>(`/executions/${executionId}/events`)).body;
  const registry = h.app.get<AdapterRegistry>(ADAPTER_REGISTRY);
  const real = registry.forTool.bind(registry);
  vi.spyOn(registry, "forTool").mockImplementation((key: string) => (key === "browser.screenshot" ? screenshotAdapter : real(key)));
}, 120_000);
afterAll(async () => {
  vi.restoreAllMocks();
  await (h as Harness | undefined)?.stop();
});

const raw = (path: string): Promise<Response> => fetch(`${h.baseUrl}${path}`, { headers: c.sessionCookie ? { cookie: c.sessionCookie } : {} });

describe("gateway: images that come back in a tool result", () => {
  it("an image in a resource tool result is stored as a capture with source 'screenshot', linked to the invocation, without a second photo", async () => {
    const r = await call("ri1", "browser.screenshot", {});
    expect(r.body).toMatchObject({ status: "succeeded" });
    const evs = await events();
    const inv = evs.find((e) => e.type === "tool.requested")?.toolInvocationId;
    const rows = await h.sql.query<{ id: string; source: string; tool_invocation_id: string; width: number; height: number; event_id: string }>("SELECT id, source, tool_invocation_id, width, height, event_id FROM nexus.visual_captures WHERE execution_id = $1", [executionId]);
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]).toMatchObject({ source: "screenshot", tool_invocation_id: inv, width: 1, height: 1 });
    const cap = evs.find((e) => e.type === "visual.captured");
    expect(cap?.visualCaptureId).toBe(rows.rows[0]?.id);
    expect(secondShot).not.toHaveBeenCalled();
  }, 60_000);

  it("a capture without a resource is listed with a null resourceId and its image is served", async () => {
    const blob = await h.sql.query<{ blob_id: string }>("SELECT blob_id FROM nexus.visual_captures WHERE execution_id = $1 LIMIT 1", [executionId]);
    const id = "01a20b05-0000-7000-8000-000000000001";
    await h.sql.query("INSERT INTO nexus.visual_captures (id, execution_id, resource_id, phase, source, blob_id, width, height, delete_after) VALUES ($1, $2, NULL, 'after_action', 'mcp', $3, 1, 1, now() + interval '1 day')", [id, executionId, blob.rows[0]?.blob_id]);
    const list = (await c.get<Array<{ id: string; resourceId: string | null; source: string }>>(`/executions/${executionId}/captures`)).body;
    expect(list.find((x) => x.id === id)).toMatchObject({ resourceId: null, source: "mcp" });
    expect((await raw(`/captures/${id}/image`)).status).toBe(200);
  }, 60_000);
});
