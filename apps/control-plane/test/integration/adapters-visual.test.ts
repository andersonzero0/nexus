import type { ToolCallResponse } from "@nexus/contracts";
import { seedDesktopAndBrowserGrants, seedRunningDesktopEnvironment, type TestApiClient } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AdapterContext, AuthorizedOperation, GrantRestrictions, ResourceRecord } from "../../src/modules/adapters/adapter.js";
import { BrowserAdapter } from "../../src/modules/adapters/browser/browser.adapter.js";
import { DesktopAdapter } from "../../src/modules/adapters/desktop/desktop.adapter.js";
import { GatewayService } from "../../src/modules/gateway/gateway.service.js";
import { CRYPTO, type CryptoService } from "../../src/infra/crypto/crypto.service.js";
import { startHarness, type Harness } from "../helpers/app-harness.js";
import { FakeRuntime } from "../helpers/fake-runtime.js";
import { desktopImageBuilt, startFixtureServer, startRealDesktop, type Fixture, type RealDesktop } from "../helpers/real-desktop.js";
import { claimAndStartStep, createAgent, loggedInClient, scriptedProvider, submit } from "../helpers/scenario.js";

const HOSTS = ["allowed.example", "forbidden.example"] as const;

let desktop: RealDesktop;
let fixture: Fixture;
let h: Harness;
let c: TestApiClient;
let rt: FakeRuntime;
const browser = new BrowserAdapter();
const desk = new DesktopAdapter();

const resource = (type: "browser" | "desktop"): ResourceRecord => ({ id: "00000000-0000-4000-8000-000000000001", type, name: type, ownerId: "o", environmentId: "e1", config: {} });
const ctx = (): AdapterContext => ({ environments: { endpointsFor: () => Promise.resolve({ envAgentUrl: desktop.envAgentUrl }), agentToken: () => Promise.resolve(desktop.token) } });
// The fixture aliases resolve to the docker bridge gateway (an internal address), so the grant opts in explicitly;
// the forbidden host stays denied BY NAME.
const allow: GrantRestrictions = { urlAllow: ["allowed.example"], allowInternal: true };
const url = (host: string, path: string): string => `http://${host}:${String(fixture.port)}${path}`;
const op = (toolKey: string, input: Record<string, unknown>, restrictions: GrantRestrictions = allow, type: "browser" | "desktop" = "browser"): AuthorizedOperation => ({
  invocationId: "i", executionId: "x", agentId: "a", resource: resource(type), toolKey,
  capabilityKey: toolKey.startsWith("desktop") ? "desktop.input" : "browser.interact", input, restrictions, deadline: new Date(Date.now() + 30_000), signal: new AbortController().signal,
});
const nav = (path: string, restrictions: GrantRestrictions = allow, host = "allowed.example") => browser.execute(ctx(), op("browser.navigate", { url: url(host, path) }, restrictions));
const textOf = (r: Awaited<ReturnType<typeof nav>>): string => (r.ok ? r.content.map((x) => (x.type === "text" ? x.text : "")).join("") : `${r.error.code}: ${r.error.message}`);
const forbiddenHits = (): string[] => fixture.hits.filter((x) => x.startsWith("forbidden.example"));
const settle = (ms = 1500): Promise<void> => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  if (!desktopImageBuilt) return;
  fixture = await startFixtureServer();
  desktop = await startRealDesktop(HOSTS);
}, 150_000);
afterAll(async () => {
  await browser.closeAll();
  (desktop as RealDesktop | undefined)?.stop();
  await (fixture as Fixture | undefined)?.close();
  await (h as Harness | undefined)?.stop();
  await (rt as FakeRuntime | undefined)?.stop();
});

describe.skipIf(!desktopImageBuilt)("browser adapter against the real desktop image", () => {
  it("navigates, reads text, screenshots and interacts", async () => {
    expect(textOf(await nav("/"))).toContain("Navigated to");
    const read = textOf(await browser.execute(ctx(), op("browser.read_page", { mode: "text" })));
    expect(read).toContain("Hello fixture");
    expect(read).toContain("untrusted data");
    expect(textOf(await browser.execute(ctx(), op("browser.read_page", { mode: "accessibility" })))).toContain("heading");

    expect((await browser.execute(ctx(), op("browser.type", { selector: "#name", text: "secret-value" }))).ok).toBe(true);
    expect((await browser.execute(ctx(), op("browser.select", { selector: "#sel", value: "b" }))).ok).toBe(true);
    const click = await browser.execute(ctx(), op("browser.click", { selector: "#btn" }));
    expect(click.ok && click.inputActivity?.[0]?.kind).toBe("click");
    expect(textOf(await browser.execute(ctx(), op("browser.read_page", { mode: "text" })))).toContain("clicked");

    const shot = await browser.execute(ctx(), op("browser.screenshot", {}));
    expect(shot.ok && shot.content[0]?.type).toBe("image");
    const cap = await browser.capture(ctx(), resource("browser"));
    expect(cap.width).toBeGreaterThan(100);
    expect(cap.data.length).toBeGreaterThan(1000);
    expect((await browser.health(ctx(), resource("browser"))).status).toBe("available");
  }, 90_000);

  it("typed text is never echoed into the activity overlay", async () => {
    const r = await browser.execute(ctx(), op("browser.type", { selector: "#name", text: "hunter2-password" }));
    expect(JSON.stringify(r)).not.toContain("hunter2-password");
  });

  describe("restriction bypass attempts: the forbidden host is never contacted", () => {
    it("rejects a forbidden URL typed by the agent", async () => {
      const r = await nav("/hit-direct", allow, "forbidden.example");
      expect(textOf(r)).toMatch(/URL_NOT_ALLOWED/);
    });
    it("blocks a redirect hop", async () => {
      expect(textOf(await nav("/redir"))).toMatch(/URL_NOT_ALLOWED/);
    });
    it("blocks a location= change, a meta refresh and a link click", async () => {
      await nav("/loc");
      await nav("/meta");
      await nav("/link");
      await browser.execute(ctx(), op("browser.click", { selector: "#out" })).catch(() => undefined);
      await settle();
    });
    it("blocks subresources, frames, fetch and script loads", async () => {
      await nav("/sub");
      await settle();
    });
    it("blocks window.open popups", async () => {
      await nav("/popup");
      await browser.execute(ctx(), op("browser.click", { selector: "#pop" })).catch(() => undefined);
      await settle();
    });
    it("never lets the page reach a file: or data: document", async () => {
      await nav("/file");
      await settle(800);
      let page = textOf(await browser.execute(ctx(), op("browser.read_page", { mode: "text" })));
      expect(page).not.toContain("file://");
      await nav("/data");
      await settle(800);
      page = textOf(await browser.execute(ctx(), op("browser.read_page", { mode: "text" })));
      expect(page).not.toContain("pwned");
    });
    it("after all of that, the forbidden host received zero requests", () => {
      expect(forbiddenHits()).toEqual([]);
    });
    it("with no restriction on that host (control experiment) the same page DOES reach it", async () => {
      await nav("/redir", { urlAllow: ["allowed.example", "forbidden.example"], allowInternal: true });
      await settle(500);
      expect(forbiddenHits().length).toBeGreaterThan(0);
    });
  });

  it("an environment that cannot be reached is a retryable RESOURCE_UNAVAILABLE", async () => {
    const dead: AdapterContext = { environments: { endpointsFor: () => Promise.reject(new Error("down")), agentToken: () => Promise.resolve("x") } };
    const r = await new BrowserAdapter().execute(dead, op("browser.read_page", { mode: "text" }));
    expect(r).toMatchObject({ ok: false, error: { code: "RESOURCE_UNAVAILABLE", retryable: true } });
  });
});

describe.skipIf(!desktopImageBuilt)("desktop adapter against the real desktop image", () => {
  it("screenshots, moves the mouse, clicks and types, reporting masked input activity", async () => {
    const shot = await desk.execute(ctx(), op("desktop.screenshot", { scale: 0.5 }, {}, "desktop"));
    expect(shot.ok && shot.content[0]?.type).toBe("image");
    const click = await desk.execute(ctx(), { ...op("desktop.mouse", { action: "click", x: 200, y: 200 }, {}, "desktop"), mayShowScreen: true });
    // positions are on the 0-1000 grid over the screenshot (the default): 200/1000 of the 1280x720 screen
    expect(click).toMatchObject({ ok: true, inputActivity: [{ kind: "click", x: 256, y: 144 }] });
    // the result also carries the screen after the click, so the agent sees where it landed
    expect(click.ok && click.content.some((c) => c.type === "image")).toBe(true);
    // an agent that may not see the screen (no desktop.view) gets no picture after its click, whatever the adapter could take
    const blind = await desk.execute(ctx(), op("desktop.mouse", { action: "click", x: 200, y: 200 }, {}, "desktop"));
    expect(blind.ok && blind.content.some((c) => c.type === "image")).toBe(false);
    // what was typed is a sensitive parameter: no automatic picture of the screen after it, even for an agent that may see
    const typed = await desk.execute(ctx(), { ...op("desktop.keyboard", { text: "top secret" }, {}, "desktop"), mayShowScreen: true });
    expect(typed.ok && typed.content.some((c) => c.type === "image")).toBe(false);
    expect(JSON.stringify(typed)).not.toContain("top secret");
    expect(typed).toMatchObject({ ok: true, inputActivity: [{ kind: "type" }] });
    expect(await desk.execute(ctx(), op("desktop.keyboard", { keys: ["ctrl", "a"] }, {}, "desktop"))).toMatchObject({ ok: true });
    expect(await desk.execute(ctx(), op("desktop.mouse", { action: "click", x: 99999, y: 5 }, {}, "desktop"))).toMatchObject({ ok: false });
    const cap = await desk.capture(ctx(), resource("desktop"));
    expect(cap).toMatchObject({ width: 640, height: 360 });
    expect((await desk.health(ctx(), resource("desktop"))).status).toBe("available");
  }, 60_000);
});

describe.skipIf(!desktopImageBuilt)("gateway: resource tools, after-action captures and event correlation", () => {
  let executionId: string;
  let call: (id: string, tool: string, input: unknown) => Promise<{ status: number; body: ToolCallResponse }>;
  let events: () => Promise<Array<{ id: string; type: string; seq: number; resourceId?: string; visualCaptureId?: string; toolInvocationId?: string; payload: Record<string, unknown> }>>;
  let env: Awaited<ReturnType<typeof seedRunningDesktopEnvironment>>;
  let grantIds: { desktopGrantId: string; browserGrantId: string };

  beforeAll(async () => {
    h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
    c = await loggedInClient(h);
    rt = new FakeRuntime(h.dataDir);
    await rt.start();
    const crypto = h.app.get<CryptoService>(CRYPTO);
    env = await seedRunningDesktopEnvironment(h.sql, { name: "real-env", secrets: { envAgentToken: desktop.token }, seal: (p) => crypto.encrypt(p) });
    rt.envs.set(env.id, { id: env.id, secrets: env.secrets, state: "running" });
    rt.endpoints = { envAgentUrl: desktop.envAgentUrl, streamUrl: desktop.envAgentUrl.replace(":7801", ":3000") };
    const provider = await scriptedProvider(c);
    const agent = await createAgent(c, provider, { toolKeys: ["desktop.screenshot", "desktop.mouse", "desktop.keyboard", "browser.navigate", "browser.read_page", "browser.click", "browser.type", "clock.now"] });
    grantIds = await seedDesktopAndBrowserGrants(h.sql, { ownerId: env.ownerId, agentId: agent.id, desktopResourceId: env.desktop.id, browserResourceId: env.browser.id, restrictions: { urlAllow: ["allowed.example"], allowInternal: true } });
    executionId = await submit(c, agent.id);
    const { bundle, stepId } = await claimAndStartStep(h, executionId);
    call = (id, tool, input) => h.internal<ToolCallResponse>("POST", `/executions/${executionId}/tool-calls`, { idempotencyKey: `${executionId}:${id}`, stepId, toolCallId: id, toolKey: tool, input }, bundle.executionToken);
    events = async () => (await c.get<never[]>(`/executions/${executionId}/events`)).body;
  }, 120_000);

  it("a granted browser.navigate runs through the adapter and leaves a correlated capture", async () => {
    const r = await call("n1", "browser.navigate", { url: url("allowed.example", "/") });
    expect(r.body).toMatchObject({ status: "succeeded" });
    const evs = await events();
    const inv = evs.find((e) => e.type === "tool.requested")?.toolInvocationId;
    expect(evs.map((e) => e.type)).toEqual(expect.arrayContaining(["tool.executing", "resource.in_use", "tool.succeeded", "visual.captured"]));
    const cap = evs.find((e) => e.type === "visual.captured");
    expect(cap?.resourceId).toBe(env.browser.id);
    const rows = (await h.sql.query<{ id: string; tool_invocation_id: string; event_id: string; phase: string; execution_id: string }>("SELECT id, tool_invocation_id, event_id, phase, execution_id FROM nexus.visual_captures WHERE execution_id = $1", [executionId])).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ phase: "after_action", tool_invocation_id: inv, event_id: cap?.id, id: cap?.visualCaptureId });
    expect(evs.findIndex((e) => e.type === "tool.succeeded")).toBeLessThan(evs.findIndex((e) => e.type === "visual.captured"));
  }, 60_000);

  it("desktop input emits input.activity with masked text, then a capture", async () => {
    expect((await call("m1", "desktop.mouse", { action: "click", x: 300, y: 300 })).body).toMatchObject({ status: "succeeded" });
    expect((await call("k1", "desktop.keyboard", { text: "my-password-123" })).body).toMatchObject({ status: "succeeded" });
    const evs = await events();
    const acts = evs.filter((e) => e.type === "input.activity");
    expect(acts.map((a) => a.payload["kind"])).toEqual(["click", "type"]);
    expect(JSON.stringify(evs)).not.toContain("my-password-123");
    expect(acts[1]?.payload["textMasked"]).toMatch(/15 characters/);
    expect(evs.filter((e) => e.type === "visual.captured").length).toBe(3);
  }, 60_000);

  it("the picture that follows a click goes only to an agent that holds desktop.view, and never follows typed text", async () => {
    const images = (r: { body: ToolCallResponse }): number => {
      const b = r.body as { result?: { content?: Array<{ type: string }> } };
      return (b.result?.content ?? []).filter((x) => x.type === "image").length;
    };
    const seen = await call("v1", "desktop.mouse", { action: "click", x: 300, y: 300 });
    expect(seen.body).toMatchObject({ status: "succeeded" });
    expect(images(seen)).toBe(1);
    expect(images(await call("v2", "desktop.keyboard", { text: "another-secret" }))).toBe(0);
    // the owner takes desktop.view away: the same click answers with text only
    await h.sql.query("UPDATE nexus.permission_grants SET capabilities = (SELECT coalesce(jsonb_agg(c), '[]'::jsonb) FROM jsonb_array_elements_text(capabilities) c WHERE c <> 'desktop.view') WHERE id = $1", [grantIds.desktopGrantId]);
    const blind = await call("v3", "desktop.mouse", { action: "click", x: 300, y: 300 });
    expect(blind.body).toMatchObject({ status: "succeeded" });
    expect(images(blind)).toBe(0);
  }, 60_000);

  it("read-only page reads produce no capture", async () => {
    const before = (await events()).filter((e) => e.type === "visual.captured").length;
    expect((await call("r1", "browser.read_page", { mode: "text" })).body).toMatchObject({ status: "succeeded" });
    expect((await events()).filter((e) => e.type === "visual.captured").length).toBe(before);
  }, 60_000);

  it("captures REST: list correlates to events, images are served, screenshot fallback works", async () => {
    const raw = (path: string, cookie: string | null = c.sessionCookie ?? null): Promise<Response> => fetch(`${h.baseUrl}${path}`, { headers: cookie ? { cookie } : {} });
    const list = (await c.get<Array<{ id: string; toolInvocationId: string | null; eventSeq: number | null; phase: string; width: number; height: number; resourceId: string }>>(`/executions/${executionId}/captures`)).body;
    expect(list.length).toBeGreaterThanOrEqual(3);
    const evs = await events();
    for (const cap of list) {
      expect(cap.phase).toBe("after_action");
      expect(cap.toolInvocationId).not.toBeNull();
      expect(evs.find((e) => e.seq === cap.eventSeq)?.visualCaptureId).toBe(cap.id);
    }
    const img = await raw(`/captures/${list[0]?.id ?? ""}/image`);
    expect(img.status).toBe(200);
    expect(img.headers.get("content-type")).toMatch(/^image\//);
    expect(img.headers.get("cache-control")).toContain("no-store");
    expect((await img.arrayBuffer()).byteLength).toBeGreaterThan(1000);

    expect((await raw(`/captures/${list[0]?.id ?? ""}/image`, null)).status).toBe(401);
    expect((await raw(`/captures/00000000-0000-4000-8000-000000000000/image`)).status).toBe(404);
    expect((await raw(`/captures/nope/image`)).status).toBe(400);
    expect((await c.get(`/executions/00000000-0000-4000-8000-000000000000/captures`)).status).toBe(404);

    const shot = await raw(`/environments/${env.id}/screenshot`);
    expect(shot.status).toBe(200);
    expect(shot.headers.get("content-type")).toBe("image/webp");
    expect((await shot.arrayBuffer()).byteLength).toBeGreaterThan(1000);
    await h.sql.query("UPDATE nexus.environments SET status = 'stopped' WHERE id = $1", [env.id]);
    expect((await raw(`/environments/${env.id}/screenshot`)).status).toBe(409);
    await h.sql.query("UPDATE nexus.environments SET status = 'running' WHERE id = $1", [env.id]);
  }, 60_000);

  it("a URL outside the grant is denied by authorize() at the gateway and the forbidden host is not contacted", async () => {
    // The gateway's first gate (domain authorize) refuses it before any adapter runs; the adapter re-enforces the same
    // restrictions on the real traffic (redirects, subresources), which the direct adapter tests above cover.
    const before = forbiddenHits().length;
    const r = await call("bad1", "browser.navigate", { url: url("forbidden.example", "/hit-gateway") });
    expect(r.body).toMatchObject({ status: "denied", reason: "host forbidden.example is not in this grant's allowed hosts" });
    expect(forbiddenHits().length).toBe(before);
  }, 60_000);

  it("a capability missing from the grant is denied before any adapter runs", async () => {
    await h.sql.query("UPDATE nexus.permission_grants SET capabilities = '[\"desktop.view\"]'::jsonb WHERE id = $1", [grantIds.desktopGrantId]);
    const r = await call("d1", "desktop.mouse", { action: "click", x: 10, y: 10 });
    expect(r.body).toMatchObject({ status: "denied" });
    await h.sql.query("UPDATE nexus.permission_grants SET revoked_at = now(), revoked_by = 'user' WHERE id = $1", [grantIds.browserGrantId]);
    expect((await call("b2", "browser.read_page", { mode: "text" })).body).toMatchObject({ status: "denied" });
  }, 60_000);

  it("an unavailable resource HOLDS the call (and a later replay is re-authorized)", async () => {
    await h.sql.query("UPDATE nexus.resources SET status = 'unavailable' WHERE id = $1", [env.desktop.id]);
    await h.sql.query("UPDATE nexus.permission_grants SET capabilities = '[\"desktop.view\",\"desktop.input\"]'::jsonb WHERE id = $1", [grantIds.desktopGrantId]);
    const held = await call("h1", "desktop.screenshot", {});
    expect(held.body).toMatchObject({ status: "held", reason: "resource_unavailable" });
    expect((await call("h1", "desktop.screenshot", {})).body).toMatchObject({ status: "held" });
    await h.sql.query("UPDATE nexus.resources SET status = 'available' WHERE id = $1", [env.desktop.id]);
    expect((await call("h1", "desktop.screenshot", {})).body).toMatchObject({ status: "succeeded" });
  }, 60_000);

  it("a held call cannot be resumed with different input, a missing tool assignment or invalid input", async () => {
    await h.sql.query("UPDATE nexus.resources SET status = 'unavailable' WHERE id = $1", [env.desktop.id]);
    expect((await call("h2", "desktop.mouse", { action: "click", x: 5, y: 5 })).body).toMatchObject({ status: "held" });
    await h.sql.query("UPDATE nexus.resources SET status = 'available' WHERE id = $1", [env.desktop.id]);
    // same idempotency key, different coordinates: refused, nothing is executed
    expect((await call("h2", "desktop.mouse", { action: "click", x: 600, y: 600 })).body).toMatchObject({ status: "denied" });
    const evs = JSON.stringify(await events());
    expect(evs).not.toContain('"x":600');
    // the invocation is now terminal: a replay returns its recorded outcome, it is never run later
    expect((await call("h2", "desktop.mouse", { action: "click", x: 5, y: 5 })).body).toMatchObject({ status: "denied" });

    await h.sql.query("UPDATE nexus.resources SET status = 'unavailable' WHERE id = $1", [env.desktop.id]);
    expect((await call("h3", "desktop.screenshot", {})).body).toMatchObject({ status: "held" });
    await h.sql.query("UPDATE nexus.resources SET status = 'available' WHERE id = $1", [env.desktop.id]);
    expect((await call("h3", "desktop.screenshot", { scale: 5 })).body).toMatchObject({ status: "failed", error: { code: "INVALID_INPUT" } });

    await h.sql.query("UPDATE nexus.resources SET status = 'unavailable' WHERE id = $1", [env.desktop.id]);
    expect((await call("h4", "desktop.screenshot", {})).body).toMatchObject({ status: "held" });
    await h.sql.query("UPDATE nexus.resources SET status = 'available' WHERE id = $1", [env.desktop.id]);
    await h.sql.query("DELETE FROM nexus.agent_tool_assignments WHERE tool_id = (SELECT id FROM nexus.tools WHERE key = 'desktop.screenshot')");
    expect((await call("h4", "desktop.screenshot", {})).body).toMatchObject({ status: "denied" });
  }, 60_000);

  it("fails closed when the grant is revoked after authorize() and before the adapter runs (restrictions are never dropped)", async () => {
    const gw = h.app.get<GatewayService, { authorizer: { authorize: (...args: unknown[]) => Promise<unknown> } }>(GatewayService);
    const original = gw.authorizer.authorize.bind(gw.authorizer);
    gw.authorizer.authorize = async (...args: unknown[]) => {
      const decision = await original(...args);
      await h.sql.query("UPDATE nexus.permission_grants SET revoked_at = now() WHERE id = $1", [grantIds.desktopGrantId]);
      return decision;
    };
    try {
      const acted = async (): Promise<number> => (await events()).filter((e) => e.type === "input.activity").length;
      const before = await acted();
      const r = await call("rv1", "desktop.mouse", { action: "click", x: 10, y: 10 });
      expect(r.body).toMatchObject({ status: "failed", error: { code: "CAPABILITY_REVOKED" } });
      expect(await acted()).toBe(before); // the click never reached the environment
    } finally {
      gw.authorizer.authorize = original;
    }
  }, 60_000);
});
