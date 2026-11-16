import { createAgent, loggedInClient, scriptedProvider } from "../helpers/scenario.js";
import { markTemplateImageReady, revokeGrant, seedDesktopAndBrowserGrants, seedEnvironment, seedResourceGrant, seedRunningDesktopEnvironment } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "../helpers/app-harness.js";

let h: Harness;
let agentId: string;

beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" });
  const c = await loggedInClient(h);
  agentId = (await createAgent(c, await scriptedProvider(c))).id;
});
afterAll(async () => {
  await (h as Harness | undefined)?.stop();
});

describe("testkit US2 fixtures (T162)", () => {
  it("seeds a running desktop environment with M1 resources only, exclusive and available", async () => {
    const env = await seedRunningDesktopEnvironment(h.sql, { name: "fx-env" });
    expect(env.resources.map((r) => r.type).sort()).toEqual(["browser", "desktop"]);
    const rows = await h.sql.query<{ type: string; status: string; exclusive: boolean; origin_id: string }>(
      "SELECT type, status, exclusive, origin_id FROM nexus.resources WHERE origin_id = $1",
      [env.id],
    );
    expect(rows.rows).toHaveLength(2);
    expect(rows.rows.every((r) => r.status === "available" && r.exclusive)).toBe(true);
    const e = await h.sql.query<{ status: string; last_started_at: Date | null }>("SELECT status, last_started_at FROM nexus.environments WHERE id = $1", [env.id]);
    expect(e.rows[0]?.status).toBe("running");
    expect(e.rows[0]?.last_started_at).not.toBeNull();
  });

  it("includeM2 also registers terminal and filesystem", async () => {
    const env = await seedRunningDesktopEnvironment(h.sql, { name: "fx-m2", includeM2: true });
    expect(env.resources.map((r) => r.type).sort()).toEqual(["browser", "desktop", "filesystem", "terminal"]);
  });

  it("environment names stay unique per owner (DB constraint still applies to fixtures)", async () => {
    await seedEnvironment(h.sql, { name: "fx-dup" });
    await expect(seedEnvironment(h.sql, { name: "fx-dup" })).rejects.toThrow(/environments_owner_name_uq/);
  });

  it("marks the template image ready", async () => {
    await markTemplateImageReady(h.sql);
    const r = await h.sql.query<{ image_status: string }>("SELECT image_status FROM nexus.environment_templates WHERE key = 'linux-desktop'");
    expect(r.rows[0]?.image_status).toBe("ready");
  });

  it("grants are active until revoked; a second active grant for the same agent+resource is rejected", async () => {
    const env = await seedRunningDesktopEnvironment(h.sql, { name: "fx-grants" });
    const { browserGrantId } = await seedDesktopAndBrowserGrants(h.sql, {
      ownerId: env.ownerId,
      agentId,
      desktopResourceId: env.desktop.id,
      browserResourceId: env.browser.id,
      restrictions: { urlAllow: ["example.com"] },
    });
    await expect(seedResourceGrant(h.sql, { ownerId: env.ownerId, agentId, resourceId: env.browser.id, capabilities: ["browser.read"] })).rejects.toThrow(/permission_grants_active_resource_uq/);
    await revokeGrant(h.sql, browserGrantId);
    const g = await h.sql.query<{ revoked_at: Date | null; revoked_by: string | null; restrictions: unknown }>("SELECT revoked_at, revoked_by, restrictions FROM nexus.permission_grants WHERE id = $1", [browserGrantId]);
    expect(g.rows[0]?.revoked_by).toBe("user");
    expect(g.rows[0]?.restrictions).toEqual({ urlAllow: ["example.com"] });
    await expect(revokeGrant(h.sql, browserGrantId)).rejects.toThrow(/no id/);
  });
});
