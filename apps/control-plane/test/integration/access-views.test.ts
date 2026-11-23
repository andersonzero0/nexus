import type { AgentAccess, Grant, ResourceDetail } from "@nexus/contracts";
import { seedRunningDesktopEnvironment, type TestApiClient } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "../helpers/app-harness.js";
import { createAgent, loggedInClient, scriptedProvider } from "../helpers/scenario.js";

let h: Harness;
let c: TestApiClient;
let env: Awaited<ReturnType<typeof seedRunningDesktopEnvironment>>;
let provider: Awaited<ReturnType<typeof scriptedProvider>>;

beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
  c = await loggedInClient(h);
  provider = await scriptedProvider(c);
  env = await seedRunningDesktopEnvironment(h.sql, { name: "views-env" });
}, 120_000);
afterAll(async () => {
  await (h as Harness | undefined)?.stop();
});

const grant = (agentId: string, resourceId: string, capabilities: string[], restrictions?: Record<string, unknown>) =>
  c.post<Grant>("/grants", { agentId, targetKind: "resource", resourceId, capabilities, ...(restrictions ? { restrictions } : {}) });
const access = async (agentId: string): Promise<AgentAccess> => (await c.get<AgentAccess>(`/agents/${agentId}/access`)).body;
const detail = async (resourceId: string): Promise<ResourceDetail> => (await c.get<ResourceDetail>(`/resources/${resourceId}`)).body;

describe("GET /resources/:id — which agents hold which capabilities (US3-AS5)", () => {
  it("lists exactly the agents with an active grant, their capabilities and restrictions", async () => {
    const reader = await createAgent(c, provider, { name: "reader" });
    const driver = await createAgent(c, provider, { name: "driver" });
    const stranger = await createAgent(c, provider, { name: "stranger" });
    const gone = await createAgent(c, provider, { name: "gone" });
    await grant(reader.id, env.browser.id, ["browser.read"], { urlAllow: ["*.example.com"] });
    await grant(driver.id, env.browser.id, ["browser.navigate", "browser.read", "browser.interact"]);
    const revoked = (await grant(gone.id, env.browser.id, ["browser.read"])).body;
    await c.delete(`/grants/${revoked.id}`);

    const d = await detail(env.browser.id);
    const by = new Map(d.agents.map((a) => [a.agent.name, a]));
    expect([...by.keys()].sort()).toEqual(["driver", "reader"]);
    expect(by.get("reader")).toMatchObject({ capabilities: ["browser.read"], restrictions: { urlAllow: ["*.example.com"] } });
    expect(by.get("driver")).toMatchObject({ capabilities: ["browser.navigate", "browser.read", "browser.interact"], restrictions: null });
    expect(d.agentCount).toBe(2);
    expect(d.agents.some((a) => a.agent.id === stranger.id)).toBe(false);
    // the registry list agrees with the detail
    expect((await c.get<Array<{ id: string; agentCount: number }>>("/resources")).body.find((r) => r.id === env.browser.id)?.agentCount).toBe(2);
  });

  it("does not list a deleted agent", async () => {
    const a = await createAgent(c, provider, { name: "ephemeral" });
    await grant(a.id, env.desktop.id, ["desktop.view"]);
    expect((await detail(env.desktop.id)).agents.some((x) => x.agent.id === a.id)).toBe(true);
    expect((await c.delete(`/agents/${a.id}`)).status).toBe(204);
    expect((await detail(env.desktop.id)).agents.some((x) => x.agent.id === a.id)).toBe(false);
  });
});

describe("GET /agents/:id/access — what one agent can reach (US3-AS6, FR-006, FR-039)", () => {
  it("shows tools, authorized resources, capabilities and usable tools together", async () => {
    const a = await createAgent(c, provider, { toolKeys: ["clock.now", "desktop.screenshot", "desktop.mouse", "browser.navigate", "browser.read_page"] });
    const g = (await grant(a.id, env.desktop.id, ["desktop.view"])).body;
    await grant(a.id, env.browser.id, ["browser.navigate", "browser.read"], { urlAllow: ["example.com"] });

    const v = await access(a.id);
    // global vs resource tools are distinguished; usable follows the grants
    const tool = (k: string) => v.tools.find((t) => t.key === k);
    expect(tool("clock.now")).toMatchObject({ kind: "global", usable: true, reason: null });
    expect(tool("desktop.screenshot")).toMatchObject({ kind: "resource", usable: true });
    expect(tool("desktop.mouse")).toMatchObject({ kind: "resource", usable: false });
    expect(tool("desktop.mouse")?.reason).toContain("desktop.input");

    const desk = v.resources.find((r) => r.resource.id === env.desktop.id);
    expect(desk).toMatchObject({ grant: { id: g.id, restrictions: null }, capabilities: ["desktop.view"], toolsUsable: ["desktop.screenshot"], resource: { type: "desktop", status: "available" } });
    const br = v.resources.find((r) => r.resource.id === env.browser.id);
    expect(br?.toolsUsable.sort()).toEqual(["browser.navigate", "browser.read_page"]);
    expect(br?.grant.restrictions).toEqual({ urlAllow: ["example.com"] });
    expect(v.warnings.some((w) => w.startsWith("desktop.mouse"))).toBe(true);
  });

  it("an agent with no grants sees only its global tools as usable and a warning per ungranted resource tool", async () => {
    const a = await createAgent(c, provider, { toolKeys: ["clock.now", "browser.navigate"] });
    const v = await access(a.id);
    expect(v.resources).toEqual([]);
    expect(v.tools.filter((t) => t.usable).map((t) => t.key)).toEqual(["clock.now"]);
    expect(v.warnings.join("\n")).toContain("browser.navigate");
  });

  it("warns when a grant exists but the agent has no tool that could use it (connected yet inert)", async () => {
    const a = await createAgent(c, provider, { toolKeys: ["clock.now"] });
    await grant(a.id, env.browser.id, ["browser.navigate", "browser.read"]);
    const v = await access(a.id);
    expect(v.resources.find((r) => r.resource.id === env.browser.id)?.toolsUsable).toEqual([]);
    expect(v.warnings.some((w) => w.includes(env.browser.name) && w.includes("no browser tool"))).toBe(true);
  });

  it("warns when a granted resource is unavailable and drops the grant once revoked", async () => {
    const extra = await seedRunningDesktopEnvironment(h.sql, { name: "views-flaky", resourceStatus: "unavailable" });
    const a = await createAgent(c, provider, { toolKeys: ["desktop.screenshot"] });
    const g = (await grant(a.id, extra.desktop.id, ["desktop.view"])).body;
    const v = await access(a.id);
    expect(v.resources[0]?.resource.status).toBe("unavailable");
    expect(v.warnings.some((w) => w.includes(extra.desktop.name) && w.includes("held"))).toBe(true);
    await c.delete(`/grants/${g.id}`);
    expect((await access(a.id)).resources).toEqual([]);
  });

  it("resource detail and agent access agree on every relationship", async () => {
    const a = await createAgent(c, provider, { name: "consistency" });
    await grant(a.id, env.desktop.id, ["desktop.view", "desktop.input"]);
    const fromAgent = (await access(a.id)).resources.find((r) => r.resource.id === env.desktop.id);
    const fromResource = (await detail(env.desktop.id)).agents.find((x) => x.agent.id === a.id);
    expect(fromAgent?.capabilities).toEqual(fromResource?.capabilities);
  });

  it("404s for an unknown agent or resource", async () => {
    const ghost = "00000000-0000-4000-8000-000000000000";
    expect((await c.get(`/agents/${ghost}/access`)).status).toBe(404);
    expect((await c.get(`/resources/${ghost}`)).status).toBe(404);
  });
});
