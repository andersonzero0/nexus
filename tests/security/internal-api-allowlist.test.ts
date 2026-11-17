import { INTERNAL_ROUTE_ALLOWLIST, type ClaimBundle } from "@nexus/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "../../apps/control-plane/test/helpers/app-harness.js";
import { claimAndStartStep, createAgent, loggedInClient, scriptedProvider, submit } from "../../apps/control-plane/test/helpers/scenario.js";
import { InternalApiServer } from "../../apps/control-plane/src/modules/internal-api/internal-api.server.js";
import { assertInternalRoutesAllowed, internalRouteViolations } from "../../apps/control-plane/src/modules/internal-api/allowlist.js";
import { statSync } from "node:fs";
import { join } from "node:path";
import { INTERNAL_SOCKET_RELATIVE } from "@nexus/contracts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
});
afterAll(async () => {
  await h?.stop();
});

describe("internal API route allowlist (FR-037, Principle III)", () => {
  it("exposes exactly the contract's routes and nothing else", () => {
    const server = h.app.get(InternalApiServer);
    expect(server.routeIds().sort()).toEqual([...INTERNAL_ROUTE_ALLOWLIST].sort());
  });

  it("has no route touching grants, approval policies, agent config, credentials, environments or resources", () => {
    const forbidden = /grant|approval|polic|agent(?!-)|credential|provider|environment|resource|secret|setting|audit/i;
    const paths = h.app.get(InternalApiServer).routeIds().map((r) => r.split(" ")[1] ?? "");
    for (const p of paths) expect(p, p).not.toMatch(forbidden);
  });

  it("the allowlist guard (T175) passes the live table and rejects any route that touches grants, resources or config", () => {
    const live = h.app.get(InternalApiServer).routes.map((r) => ({ id: r.def.id, path: r.def.path }));
    expect(() => { assertInternalRoutesAllowed(live); }).not.toThrow();
    for (const bad of ["/executions/:id/grants", "/agents/:id", "/resources", "/approval-policies", "/executions/:id/credentials", "/environments/:id", "/settings", "/executions/:id/permissions"]) {
      expect(internalRouteViolations([...live, { id: `GET ${bad}`, path: bad }]).length, bad).toBeGreaterThan(0);
    }
  });

  it("answers 404 for every public/config route name on the internal socket, even with a valid execution token", async () => {
    const c = await loggedInClient(h);
    const a = await createAgent(c, await scriptedProvider(c), { toolKeys: ["clock.now"] });
    const id = await submit(c, a.id);
    const { bundle } = await claimAndStartStep(h, id);
    const tok = bundle.executionToken;
    const probes: Array<["GET" | "POST", string]> = [
      ["GET", "/grants"], ["POST", "/grants"], ["GET", `/executions/${id}/grants`], ["GET", "/approval-policies"], ["POST", "/approval-policies"],
      ["GET", `/agents/${a.id}`], ["POST", `/agents/${a.id}`], ["GET", "/providers"], ["GET", "/environments"], ["POST", "/environments"],
      ["GET", "/resources"], ["POST", "/resources"], ["GET", "/settings"], ["GET", `/executions/${id}`], ["GET", `/executions/${id}/events`],
    ];
    for (const [m, p] of probes) {
      const r = await h.internal(m, p, m === "POST" ? {} : undefined, tok);
      expect([404, 405], `${m} ${p}`).toContain(r.status);
    }
  });

  it("is a 0600 Unix socket in a 0700 directory (not reachable over the network)", () => {
    const sock = join(h.dataDir, INTERNAL_SOCKET_RELATIVE);
    expect(statSync(sock).mode & 0o777).toBe(0o600);
    expect(statSync(join(sock, "..")).mode & 0o777).toBe(0o700);
  });
});

describe("execution token (bound to one execution + runner, revoked at terminal state)", () => {
  it("rejects requests without a token, with a service token, or with another execution's token", async () => {
    const c = await loggedInClient(h).catch(async () => {
      const x = h.client();
      await x.post("/auth/login", { passphrase: "correct horse battery staple" });
      return x;
    });
    const p = await scriptedProvider(c, "sec-provider");
    const a1 = await createAgent(c, p, { toolKeys: ["clock.now"] });
    const a2 = await createAgent(c, p, { toolKeys: ["clock.now"] });
    const e1 = await submit(c, a1.id);
    const e2 = await submit(c, a2.id);
    const s1 = await claimAndStartStep(h, e1, "runner-1");
    const s2 = await claimAndStartStep(h, e2, "runner-2");
    const hb = (id: string, token?: string) => h.internal("POST", `/executions/${id}/heartbeat`, { runnerId: "x" }, token);
    expect((await hb(e1)).status).toBe(401);
    expect((await hb(e1, h.runtimeToken)).status).toBe(401);
    expect((await hb(e1, s2.bundle.executionToken)).status).toBe(401);
    expect((await hb(e1, s1.bundle.executionToken)).status).toBe(409); // right token, wrong runnerId → not this runner's lease
    expect((await h.internal("POST", `/executions/${e1}/heartbeat`, { runnerId: "runner-1" }, s1.bundle.executionToken)).status).toBe(200);
  });

  it("a re-claim (continue) rotates the token: the previous runner's token stops working", async () => {
    const c = h.client();
    await c.post("/auth/login", { passphrase: "correct horse battery staple" });
    const p = await scriptedProvider(c, "sec-provider-2");
    const a = await createAgent(c, p, { toolKeys: ["clock.now"] });
    const id = await submit(c, a.id);
    const first = await claimAndStartStep(h, id, "runner-a");
    await h.sql.query(`UPDATE nexus.executions SET runner_lease_expires_at = now() - interval '1 minute' WHERE id = $1`, [id]);
    const second = await h.internal<ClaimBundle>("POST", `/executions/${id}/claim`, { runnerId: "runner-b", jobKind: "continue" }, h.runtimeToken);
    expect(second.status).toBe(200);
    expect((await h.internal("POST", `/executions/${id}/heartbeat`, { runnerId: "runner-a" }, first.bundle.executionToken)).status).toBe(401);
    expect((await h.internal("POST", `/executions/${id}/heartbeat`, { runnerId: "runner-b" }, second.body.executionToken)).status).toBe(200);
  });

  it("revokes the token once the execution is terminal", async () => {
    const c = h.client();
    await c.post("/auth/login", { passphrase: "correct horse battery staple" });
    const p = await scriptedProvider(c, "sec-provider-3");
    const a = await createAgent(c, p, { toolKeys: ["clock.now"] });
    const id = await submit(c, a.id);
    const { bundle } = await claimAndStartStep(h, id);
    await h.internal("POST", `/executions/${id}/finish`, { outcome: "completed", result: "done" }, bundle.executionToken);
    expect((await h.internal("POST", `/executions/${id}/heartbeat`, { runnerId: "runner-test" }, bundle.executionToken)).status).toBe(401);
    expect((await h.internal("POST", `/executions/${id}/tool-calls`, { idempotencyKey: `${id}:x`, stepId: id, toolCallId: "x", toolKey: "clock.now", input: {} }, bundle.executionToken)).status).toBe(401);
  });
});
