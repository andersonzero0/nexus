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

describe("the conversation inbox route (spec 003) is the only addition and adds no authority", () => {
  const BASELINE = [
    "POST /executions/:id/claim", "POST /executions/:id/heartbeat", "POST /executions/:id/steps", "POST /executions/:id/steps/:stepId/retry",
    "POST /executions/:id/steps/:stepId/complete", "POST /executions/:id/transcript", "POST /executions/:id/events", "POST /executions/:id/tool-calls",
    "GET /executions/:id/tool-calls/:idempotencyKey", "POST /executions/:id/finish",
  ];
  // spec 004 adds its own routes (asserted below); spec 003 added the inbox
  const SPEC_004 = ["POST /prompt-tests/:id/claim", "POST /prompt-tests/:id/result", "POST /executions/:id/reminder"];
  it("`/executions/:id/inbox` is the only new internal route of spec 003", () => {
    const added = h.app.get(InternalApiServer).routeIds().filter((r) => !BASELINE.includes(r) && !SPEC_004.includes(r));
    expect(added).toEqual(["POST /executions/:id/inbox"]);
    expect(INTERNAL_ROUTE_ALLOWLIST).toContain("POST /executions/:id/inbox");
  });

  it("is bound to the execution token and the runner, and changes no grant, policy, agent, credential, environment or resource", async () => {
    const c = h.client();
    await c.post("/auth/login", { passphrase: "correct horse battery staple" });
    const p = await scriptedProvider(c, "sec-provider-inbox");
    const agent = await createAgent(c, p, { toolKeys: ["clock.now"] });
    const other = await createAgent(c, p, { toolKeys: ["clock.now"] });
    const made = await c.post<{ conversation: { id: string }; turn: { id: string } }>(`/agents/${agent.id}/conversations`, { text: "script:chat-multistep go", clientMessageId: crypto.randomUUID() });
    const otherTurn = await c.post<{ turn: { id: string } }>(`/agents/${other.id}/conversations`, { text: "script:chat-multistep go", clientMessageId: crypto.randomUUID() });
    const turnId = made.body.turn.id;
    const mine = await claimAndStartStep(h, turnId, "runner-inbox");
    const theirs = await claimAndStartStep(h, otherTurn.body.turn.id, "runner-other");
    await c.post(`/conversations/${made.body.conversation.id}/messages`, { text: "while you work", clientMessageId: crypto.randomUUID() });
    const body = { expectedVersion: 1, stepIndex: 1, runnerId: "runner-inbox" };
    const call = (id: string, token?: string, b: unknown = body) => h.internal<Record<string, unknown>>("POST", `/executions/${id}/inbox`, b, token);

    expect((await call(turnId)).status).toBe(401); // no token
    expect((await call(turnId, h.runtimeToken)).status).toBe(401); // the service token is not an execution token
    expect((await call(turnId, theirs.bundle.executionToken)).status).toBe(401); // another execution's token
    expect((await call(turnId, mine.bundle.executionToken, { ...body, runnerId: "someone-else" })).status).toBe(409); // not this runner's lease

    const tables = ["permission_grants", "approval_policies", "agents", "provider_credentials", "environments", "resources", "tools", "agent_tool_assignments", "user_settings"];
    const snapshot = async (): Promise<string> => JSON.stringify(await Promise.all(tables.map(async (t) => (await h.sql.query(`SELECT md5(string_agg(x::text, '|' ORDER BY x::text)) AS m FROM nexus.${t} x`)).rows[0])));
    const before = await snapshot();
    const res = await call(turnId, mine.bundle.executionToken);
    expect(res.status).toBe(200);
    // the answer carries only what the owner typed, as transcript entries: no configuration, grant or secret
    expect(Object.keys(res.body).sort()).toEqual(["delivered", "entries", "version"]);
    expect(JSON.stringify(res.body)).not.toMatch(/apiKey|instructions|grant|capabilit/i);
    expect(await snapshot()).toBe(before);
  });
});

describe("the reminder route (spec 004) adds no authority", () => {
  it("is allowlisted, bound to the execution token and the runner, and only appends a platform note to the caller's own transcript", async () => {
    expect(INTERNAL_ROUTE_ALLOWLIST).toContain("POST /executions/:id/reminder");
    const c = h.client();
    await c.post("/auth/login", { passphrase: "correct horse battery staple" });
    const p = await scriptedProvider(c, "sec-provider-rem");
    const a = await createAgent(c, p, { toolKeys: ["clock.now"] });
    const b = await createAgent(c, p, { toolKeys: ["clock.now"] });
    const mine = await claimAndStartStep(h, await submit(c, a.id), "runner-rem-a");
    const theirs = await claimAndStartStep(h, await submit(c, b.id), "runner-rem-b");
    const idOf = (bundle: ClaimBundle): string => bundle.execution.id;
    const body = { runnerId: "runner-rem-a", expectedVersion: 1, stepIndex: 0 };
    const call = (id: string, token?: string, b2: unknown = body) => h.internal<Record<string, unknown>>("POST", `/executions/${id}/reminder`, b2, token);
    expect((await call(idOf(mine.bundle))).status).toBe(401); // no token
    expect((await call(idOf(mine.bundle), h.runtimeToken)).status).toBe(401); // the service token is not an execution token
    expect((await call(idOf(mine.bundle), theirs.bundle.executionToken)).status).toBe(401); // another run's token
    expect((await call(idOf(mine.bundle), mine.bundle.executionToken, { runnerId: "runner-rem-a" })).status).toBe(400); // malformed
    expect((await call(idOf(mine.bundle), mine.bundle.executionToken)).body).toEqual({ sent: false }); // nothing failed: nothing is added
  });
});

describe("the prompt Test routes (spec 004) add no authority", () => {
  it("the allowlist lists them and the live table serves exactly them", () => {
    expect(INTERNAL_ROUTE_ALLOWLIST).toContain("POST /prompt-tests/:id/claim");
    expect(INTERNAL_ROUTE_ALLOWLIST).toContain("POST /prompt-tests/:id/result");
    const ids = h.app.get(InternalApiServer).routeIds();
    expect(ids).toContain("POST /prompt-tests/:id/claim");
    expect(ids).toContain("POST /prompt-tests/:id/result");
  });

  it("an execution token or no token can neither claim nor post a result; the claim of an unknown test is refused", async () => {
    const c = h.client();
    await c.post("/auth/login", { passphrase: "correct horse battery staple" });
    const p = await scriptedProvider(c, "sec-provider-pt");
    const a = await createAgent(c, p, { toolKeys: ["clock.now"] });
    const id = await submit(c, a.id);
    const { bundle } = await claimAndStartStep(h, id);
    const unknown = "0190a0a0-0000-7000-8000-000000000001";
    for (const token of [undefined, bundle.executionToken, "x"]) {
      expect((await h.internal("POST", `/prompt-tests/${unknown}/claim`, { runnerId: "r" }, token)).status).toBe(401);
      expect((await h.internal("POST", `/prompt-tests/${unknown}/result`, { outcome: "failed", error: { code: "X", message: "m" } }, token)).status).toBe(401);
    }
    expect((await h.internal("POST", `/prompt-tests/${unknown}/claim`, { runnerId: "r" }, h.runtimeToken)).status).toBe(409);
  });
});
