import type { Grant } from "@nexus/contracts";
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
  env = await seedRunningDesktopEnvironment(h.sql, { name: "grants-env", includeM2: true });
}, 120_000);
afterAll(async () => {
  await (h as Harness | undefined)?.stop();
});

const newAgent = async (): Promise<string> => (await createAgent(c, provider)).id;
const fs = (): { id: string } => {
  const r = env.resources.find((x) => x.type === "filesystem");
  if (!r) throw new Error("no filesystem resource seeded");
  return r;
};
const audits = async (action: string, targetId: string): Promise<Array<{ outcome: string; actor_kind: string; details: Record<string, unknown> }>> =>
  (await h.sql.query<{ outcome: string; actor_kind: string; details: Record<string, unknown> }>("SELECT outcome, actor_kind, details FROM nexus.audit_records WHERE action = $1 AND target_id = $2 ORDER BY at", [action, targetId])).rows;
const grant = (agentId: string, resourceId: string, capabilities: string[], restrictions?: Record<string, unknown>) =>
  c.post<Grant>("/grants", { agentId, targetKind: "resource", resourceId, capabilities, ...(restrictions ? { restrictions } : {}) });

describe("POST /grants", () => {
  it("creates an audited grant and shows it on the resource", async () => {
    const agentId = await newAgent();
    const r = await grant(agentId, env.browser.id, ["browser.navigate", "browser.read"], { urlAllow: ["*.example.com"], urlDeny: ["bad.example.com"] });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ agentId, targetKind: "resource", resourceId: env.browser.id, toolId: null, capabilities: ["browser.navigate", "browser.read"], revokedAt: null, restrictions: { urlAllow: ["*.example.com"], urlDeny: ["bad.example.com"] } });

    const rows = await audits("grant.created", r.body.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ outcome: "success", actor_kind: "user", details: { agentId, resourceId: env.browser.id, capabilities: ["browser.navigate", "browser.read"] } });

    const detail = (await c.get<{ agents: Array<{ agent: { id: string }; capabilities: string[] }>; agentCount: number }>(`/resources/${env.browser.id}`)).body;
    expect(detail.agents.find((a) => a.agent.id === agentId)?.capabilities).toEqual(["browser.navigate", "browser.read"]);
  });

  it("rejects capabilities the resource does not carry, unknown ones, and foreign types", async () => {
    const agentId = await newAgent();
    for (const caps of [["browser.teleport"], ["desktop.view"], ["browser.read", "browser.read"]]) {
      const r = await grant(agentId, env.browser.id, caps);
      expect(r.status, JSON.stringify(caps)).toBe(400);
      expect(r.body).toMatchObject({ code: "VALIDATION_FAILED" });
    }
    // read-only desktop resource cannot be granted a capability another type owns
    expect((await grant(agentId, env.desktop.id, ["fs.read"])).status).toBe(400);
    expect((await c.get<Grant[]>(`/grants?agentId=${agentId}`)).body).toEqual([]);
  });

  it("validates restrictions on save so a malformed deny rule is never inert (validateHostGlob)", async () => {
    const agentId = await newAgent();
    const bad = await grant(agentId, env.browser.id, ["browser.navigate"], { urlDeny: ["a*b.com", "*."] });
    expect(bad.status).toBe(400);
    const paths = (bad.body as unknown as { issues: Array<{ path: Array<string | number> }> }).issues.map((i) => i.path.join("."));
    expect(paths).toEqual(expect.arrayContaining(["restrictions.urlDeny.0", "restrictions.urlDeny.1"]));
    expect((await grant(agentId, env.desktop.id, ["desktop.view"], { urlAllow: ["a.com"] })).status).toBe(400); // inapplicable key
    expect((await grant(agentId, fs().id, ["fs.read"], { paths: ["../escape"] })).status).toBe(400);
    expect((await grant(agentId, fs().id, ["fs.read"], { paths: ["docs"] })).status).toBe(201);
  });

  it("rejects unknown restriction keys, mismatched target fields, unknown agents and resources", async () => {
    const agentId = await newAgent();
    expect((await c.post("/grants", { agentId, targetKind: "resource", resourceId: env.desktop.id, capabilities: ["desktop.view"], restrictions: { nope: 1 } })).status).toBe(400);
    expect((await c.post("/grants", { agentId, targetKind: "resource", capabilities: ["desktop.view"] })).status).toBe(400);
    expect((await c.post("/grants", { agentId, targetKind: "tool", resourceId: env.desktop.id, capabilities: ["mcp.invoke"] })).status).toBe(400);
    expect((await c.post("/grants", { agentId, targetKind: "resource", resourceId: env.desktop.id, capabilities: [] })).status).toBe(400);
    const ghost = "00000000-0000-4000-8000-000000000000";
    expect((await grant(ghost, env.desktop.id, ["desktop.view"])).status).toBe(404);
    expect((await grant(agentId, ghost, ["desktop.view"])).status).toBe(404);
  });

  it("allows only one active grant per (agent, resource) and again after revocation", async () => {
    const agentId = await newAgent();
    const first = await grant(agentId, env.desktop.id, ["desktop.view"]);
    expect(first.status).toBe(201);
    const dup = await grant(agentId, env.desktop.id, ["desktop.input"]);
    expect(dup.status).toBe(409);
    expect((await c.delete(`/grants/${first.body.id}`)).status).toBe(204);
    expect((await grant(agentId, env.desktop.id, ["desktop.input"])).status).toBe(201);
  });

  it("requires a session: an unauthenticated caller gets 401 and no grant is written", async () => {
    const agentId = await newAgent();
    const anon = h.client();
    expect((await anon.post("/grants", { agentId, targetKind: "resource", resourceId: env.desktop.id, capabilities: ["desktop.view"] })).status).toBe(401);
    expect((await anon.get("/grants")).status).toBe(401);
    expect((await c.get<Grant[]>(`/grants?agentId=${agentId}`)).body).toEqual([]);
  });
});

describe("GET /grants", () => {
  it("filters by agent, resource and active flag", async () => {
    const a = await newAgent();
    const b = await newAgent();
    const ga = (await grant(a, env.desktop.id, ["desktop.view"])).body;
    const gb = (await grant(b, env.browser.id, ["browser.read"])).body;
    await c.delete(`/grants/${gb.id}`);

    expect((await c.get<Grant[]>(`/grants?agentId=${a}`)).body.map((g) => g.id)).toEqual([ga.id]);
    expect((await c.get<Grant[]>(`/grants?agentId=${b}&active=true`)).body).toEqual([]);
    const revoked = (await c.get<Grant[]>(`/grants?agentId=${b}&active=false`)).body;
    expect(revoked.map((g) => g.id)).toEqual([gb.id]);
    expect(revoked[0]?.revokedAt).not.toBeNull();
    expect((await c.get<Grant[]>(`/grants?resourceId=${env.desktop.id}&agentId=${a}`)).body).toHaveLength(1);
    expect((await c.get(`/grants?agentId=not-a-uuid`)).status).toBe(400);
  });
});

describe("PATCH /grants/:id (revoke + new grant)", () => {
  it("replaces the grant atomically, returns the new one and audits both sides", async () => {
    const agentId = await newAgent();
    const old = (await grant(agentId, env.browser.id, ["browser.navigate"])).body;
    const r = await c.patch<Grant>(`/grants/${old.id}`, { capabilities: ["browser.navigate", "browser.read"], restrictions: { urlAllow: ["example.com"] } });
    expect(r.status).toBe(200);
    expect(r.body.id).not.toBe(old.id);
    expect(r.body).toMatchObject({ capabilities: ["browser.navigate", "browser.read"], restrictions: { urlAllow: ["example.com"] }, revokedAt: null, resourceId: env.browser.id });

    const active = (await c.get<Grant[]>(`/grants?agentId=${agentId}&active=true`)).body;
    expect(active.map((g) => g.id)).toEqual([r.body.id]);
    const was = (await c.get<Grant[]>(`/grants?agentId=${agentId}&active=false`)).body;
    expect(was.map((g) => g.id)).toEqual([old.id]);
    expect((await audits("grant.revoked", old.id))[0]?.details).toMatchObject({ replacedBy: r.body.id });
    expect((await audits("grant.created", r.body.id))[0]?.details).toMatchObject({ replaces: old.id });
  });

  it("keeps unspecified fields, validates the result and 404s on a revoked or missing grant", async () => {
    const agentId = await newAgent();
    const old = (await grant(agentId, env.browser.id, ["browser.read"], { urlAllow: ["example.com"] })).body;
    const kept = await c.patch<Grant>(`/grants/${old.id}`, { capabilities: ["browser.read", "browser.interact"] });
    expect(kept.body.restrictions).toEqual({ urlAllow: ["example.com"] });
    expect((await c.patch(`/grants/${kept.body.id}`, { capabilities: ["desktop.view"] })).status).toBe(400);
    expect((await c.patch(`/grants/${kept.body.id}`, {})).status).toBe(400);
    expect((await c.patch(`/grants/${old.id}`, { capabilities: ["browser.read"] })).status).toBe(404); // already replaced
    expect((await c.patch(`/grants/00000000-0000-4000-8000-000000000000`, { capabilities: ["browser.read"] })).status).toBe(404);
    // the failed PATCH left the grant untouched
    expect((await c.get<Grant[]>(`/grants?agentId=${agentId}&active=true`)).body.map((g) => g.id)).toEqual([kept.body.id]);
  });
});

describe("DELETE /grants/:id", () => {
  it("revokes, audits once and is idempotent", async () => {
    const agentId = await newAgent();
    const g = (await grant(agentId, env.desktop.id, ["desktop.view"])).body;
    expect((await c.delete(`/grants/${g.id}`)).status).toBe(204);
    expect((await c.delete(`/grants/${g.id}`)).status).toBe(204);
    expect(await audits("grant.revoked", g.id)).toHaveLength(1);
    const row = (await h.sql.query<{ revoked_by: string; revoked_at: Date | null }>("SELECT revoked_by, revoked_at FROM nexus.permission_grants WHERE id = $1", [g.id])).rows[0];
    expect(row?.revoked_by).toBe("user");
    expect(row?.revoked_at).not.toBeNull();
    expect((await c.delete(`/grants/00000000-0000-4000-8000-000000000000`)).status).toBe(404);
  });

  it("the resource's agent list and count drop the revoked agent", async () => {
    const agentId = await newAgent();
    const g = (await grant(agentId, env.desktop.id, ["desktop.view"])).body;
    expect((await c.get<{ agents: Array<{ agent: { id: string } }> }>(`/resources/${env.desktop.id}`)).body.agents.some((a) => a.agent.id === agentId)).toBe(true);
    await c.delete(`/grants/${g.id}`);
    expect((await c.get<{ agents: Array<{ agent: { id: string } }> }>(`/resources/${env.desktop.id}`)).body.agents.some((a) => a.agent.id === agentId)).toBe(false);
  });
});

describe("grants outlive nothing they should not", () => {
  it("hard-deleting a resource removes its grants (the audited delete flow itself is US5)", async () => {
    const extra = await seedRunningDesktopEnvironment(h.sql, { name: "grants-doomed" });
    const agentId = await newAgent();
    const g = (await grant(agentId, extra.desktop.id, ["desktop.view"])).body;
    await h.sql.query("DELETE FROM nexus.resources WHERE id = $1", [extra.desktop.id]);
    expect((await h.sql.query("SELECT 1 FROM nexus.permission_grants WHERE id = $1", [g.id])).rows).toHaveLength(0);
    // the audit trail of the grant is append-only and survives
    expect(await audits("grant.created", g.id)).toHaveLength(1);
  });

  it("submission and claim re-read grants: after a revoke the agent's resource tools are no longer usable", async () => {
    const agent = await createAgent(c, provider, { toolKeys: ["desktop.screenshot", "clock.now"] });
    const g = (await grant(agent.id, env.desktop.id, ["desktop.view"])).body;
    const usable = async (): Promise<string[]> => (await c.get<{ tools: Array<{ key: string; usable: boolean }> }>(`/agents/${agent.id}/access`)).body.tools.filter((t) => t.usable).map((t) => t.key).sort();
    expect(await usable()).toEqual(["clock.now", "desktop.screenshot"]);
    await c.delete(`/grants/${g.id}`);
    expect(await usable()).toEqual(["clock.now"]);
    const submit = await c.post(`/agents/${agent.id}/executions`, { task: "look" });
    expect(submit.status).toBe(422);
    expect(submit.body).toMatchObject({ code: "PERMISSION_MISSING" });
  });
});
