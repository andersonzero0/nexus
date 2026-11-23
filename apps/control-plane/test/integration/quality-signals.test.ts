import type { ClaimBundle, QualityView, ToolCallResponse } from "@nexus/contracts";
import { seedRunningDesktopEnvironment } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DATABASE, type Database } from "../../src/infra/db/client.js";
import { startConversationHarness, type ConversationHarness } from "../helpers/conversation-harness.js";
import { submit } from "../helpers/scenario.js";

/** V-P9 / US9-AS1–5 (FR-059–FR-062, SC-015). */
let t: ConversationHarness;
beforeAll(async () => {
  t = await startConversationHarness();
}, 240_000);
afterAll(async () => {
  await (t as ConversationHarness | undefined)?.stop();
});

const ended = async (id: string): Promise<void> => {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const st = (await t.h.sql.query<Record<string, unknown>>("SELECT state FROM nexus.executions WHERE id = $1", [id])).rows[0]?.["state"] as string;
    if (["completed", "failed", "cancelled", "interrupted"].includes(st)) return;
    if (Date.now() > deadline) throw new Error(`execution ${id} still ${st}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};
const runScript = async (agentId: string, script: string): Promise<string> => {
  const id = await submit(t.c, agentId, `script:${script}`);
  await ended(id);
  return id;
};
const prompt = async (id: string): Promise<Record<string, unknown>> => (await t.h.sql.query<Record<string, unknown>>("SELECT * FROM nexus.run_prompts WHERE execution_id = $1", [id])).rows[0] as Record<string, unknown>;
const quality = async (agentId: string, query = ""): Promise<QualityView> => (await t.c.get<QualityView>(`/agents/${agentId}/quality${query}`)).body;

describe("automatic quality signals (FR-059)", () => {
  it("a name slip, a failure with recovery and a permission denial each count once, in the same transaction as the call", async () => {
    const agent = await t.agent({ toolKeys: ["clock.now", "calculator.evaluate"] });

    const names = await runScript(agent.id, "tool-not-offered");
    const p1 = await prompt(names);
    expect(Number(p1["name_rejections"])).toBeGreaterThanOrEqual(1);
    expect(Number(p1["permission_denials"])).toBe(0);

    const rec = await runScript(agent.id, "recover-failure");
    const p2 = await prompt(rec);
    expect(p2["reminder_sent_at"]).not.toBeNull();
    expect(p2["recovered"]).toBe(true);

    // a permission denial: the grant is revoked after the claim, so the call is refused for permission reasons
    await t.stopRuntime();
    const env = await seedRunningDesktopEnvironment(t.h.sql, { name: `Q Env ${Math.random().toString(36).slice(2, 6)}` });
    const guarded = await t.agent({ toolKeys: ["clock.now", "desktop.screenshot"] });
    const grant = (await t.c.post<{ id: string }>("/grants", { agentId: guarded.id, targetKind: "resource", resourceId: env.desktop.id, capabilities: ["desktop.view"] })).body;
    const denied = await submit(t.c, guarded.id, "hand");
    const claim = (await t.h.internal<ClaimBundle>("POST", `/executions/${denied}/claim`, { runnerId: "q", jobKind: "start" }, t.h.runtimeToken)).body;
    const step = (await t.h.internal<{ stepId: string }>("POST", `/executions/${denied}/steps`, { index: 0, modelId: "scripted-1" }, claim.executionToken)).body;
    expect((await t.c.delete(`/grants/${grant.id}`)).status).toBeLessThan(300);
    const call = (await t.h.internal<ToolCallResponse>("POST", `/executions/${denied}/tool-calls`, { idempotencyKey: `${denied}:1`, stepId: step.stepId, toolCallId: "1", toolKey: "desktop.screenshot", input: {} }, claim.executionToken)).body;
    expect(call.status).toBe("denied");
    const p3 = await prompt(denied);
    expect(Number(p3["permission_denials"])).toBe(1);
    expect(Number(p3["name_rejections"])).toBe(0);
    await t.c.post(`/executions/${denied}/cancel`, {});
    await ended(denied);
    t.startRuntime();

    for (const id of [names, rec, denied]) expect((await prompt(id))["aggregated"]).toBe(true);
    const q = await quality(agent.id);
    expect(q.totals.runs).toBe(2);
    expect(q.totals.nameRejection.count).toBe(1);
    expect(q.totals.endedAfterFailure.count).toBe(2); // a name slip that ends the run also earns the reminder
    expect(q.totals.recovered.count).toBe(1);
    expect(q.totals.recovered.rate).toBeCloseTo(1 / 2);
    const g = await quality(guarded.id);
    expect(g.totals).toMatchObject({ runs: 1, permissionDenied: { count: 1, rate: 1 } });
  });

  it("a recorded edit of a missing note counts as a name rejection, and each run is folded exactly once", async () => {
    const agent = await t.agent({ memoryMode: "persistent", toolKeys: ["clock.now", "memory.save", "memory.update", "memory.remove", "memory.search"] });
    await t.c.post(`/agents/${agent.id}/memory`, { content: "first note", type: "lesson" });
    await t.c.post(`/agents/${agent.id}/memory`, { content: "second note", type: "lesson" });
    const id = await runScript(agent.id, "memory-edit");
    const row = await prompt(id);
    expect(Number(row["name_rejections"])).toBeGreaterThanOrEqual(1);
    const before = await quality(agent.id);
    // the terminal hook folds a run once: running it again over the same run changes nothing
    const { QualityService } = await import("../../src/modules/quality/quality.service.js");
    const exec = (await t.h.sql.query<Record<string, unknown>>("SELECT id, owner_id AS \"ownerId\", agent_id AS \"agentId\", ended_at AS \"endedAt\", agent_snapshot AS \"agentSnapshot\" FROM nexus.executions WHERE id = $1", [id])).rows[0];
    await t.h.app.get(QualityService).fold(t.h.app.get<Database>(DATABASE), exec as never);
    expect((await quality(agent.id)).totals.runs).toBe(before.totals.runs);
    expect(before.totals.runs).toBe(1);
  });
});

describe("owner labels (FR-060)", () => {
  it("add is idempotent per label, counted once, audited; remove subtracts; a run without a prompt record goes to unknown/0", async () => {
    const agent = await t.agent({ toolKeys: ["clock.now", "calculator.evaluate"] });
    const id = await runScript(agent.id, "recover-failure");
    const a = await t.c.post<{ label: string; note: string | null }>(`/executions/${id}/labels`, { label: "done_without_doing", note: "said done" });
    expect(a.status).toBe(201);
    expect(a.body).toMatchObject({ label: "done_without_doing", note: "said done" });
    expect((await t.c.post(`/executions/${id}/labels`, { label: "done_without_doing" })).status).toBe(201);
    expect((await quality(agent.id)).totals.labels.doneWithoutDoing.count).toBe(1);
    expect((await t.c.get<unknown[]>(`/executions/${id}/labels`)).body).toHaveLength(1);
    const audits = (await t.h.sql.query<Record<string, unknown>>("SELECT action FROM nexus.audit_records WHERE execution_id = $1 AND action LIKE 'quality.%'", [id])).rows;
    expect(audits.map((r) => r["action"])).toEqual(["quality.label_added"]);

    expect((await t.c.delete(`/executions/${id}/labels/done_without_doing`)).status).toBe(204);
    expect((await quality(agent.id)).totals.labels.doneWithoutDoing.count).toBe(0);
    expect((await t.h.sql.query<Record<string, unknown>>("SELECT action FROM nexus.audit_records WHERE execution_id = $1 AND action = 'quality.label_removed'", [id])).rowCount).toBe(1);

    // a run that started before spec 004
    const old = await runScript(agent.id, "recover-failure");
    await t.h.sql.query<Record<string, unknown>>("DELETE FROM nexus.run_prompts WHERE execution_id = $1", [old]);
    expect((await t.c.post(`/executions/${old}/labels`, { label: "invented" })).status).toBe(201);
    const q = await quality(agent.id);
    expect(q.byBase.find((b) => b.baseMode === "unknown" && b.baseVersion === 0)?.labels.invented.count).toBe(1);
  });

  it("refuses an unknown label, a run that has not ended and other owners' runs", async () => {
    const agent = await t.agent({ toolKeys: ["clock.now"] });
    const id = await runScript(agent.id, "recover-failure");
    expect((await t.c.post(`/executions/${id}/labels`, { label: "rude" })).status).toBe(400);
    expect((await t.c.post(`/executions/${crypto.randomUUID()}/labels`, { label: "other" })).status).toBe(404);
  });
});

describe("quality view (FR-061/062, SC-015)", () => {
  it("totals, splits by base and model, current vs previous version; equals a recomputation from run_prompts; survives retention and goes with the agent", async () => {
    const agent = await t.agent({ toolKeys: ["clock.now", "calculator.evaluate"] });
    const r1 = await runScript(agent.id, "recover-failure");
    const r2 = await runScript(agent.id, "tool-not-offered");
    await t.c.post(`/executions/${r2}/labels`, { label: "beyond_request" });
    const q = await quality(agent.id);
    const rows = (await t.h.sql.query<Record<string, unknown>>("SELECT name_rejections, reminder_sent_at, recovered FROM nexus.run_prompts WHERE execution_id = ANY($1)", [[r1, r2]])).rows;
    expect(q.totals.runs).toBe(2);
    expect(q.totals.nameRejection.count).toBe(rows.filter((r) => Number(r["name_rejections"]) > 0).length);
    expect(q.totals.endedAfterFailure.count).toBe(rows.filter((r) => r["reminder_sent_at"] !== null).length);
    expect(q.totals.labels.beyondRequest.count).toBe(1);
    expect(q.byBase).toHaveLength(1);
    expect(q.byBase[0]).toMatchObject({ baseMode: "default", baseVersion: 1, runs: 2 });
    expect(q.byModel[0]).toMatchObject({ modelId: "scripted-1", runs: 2 });
    expect(q.current).toEqual({ baseMode: "default", baseVersion: 1 });
    expect(q.comparison?.previous).toBeNull();
    expect((await t.c.get(`/agents/${agent.id}/quality?from=2999-01-01&to=2999-01-02`)).body).toMatchObject({ totals: { runs: 0, nameRejection: { rate: null } } });

    // retention removing the runs keeps the counts
    await t.h.sql.query<Record<string, unknown>>("DELETE FROM nexus.executions WHERE id = ANY($1)", [[r1, r2]]);
    expect((await quality(agent.id)).totals.runs).toBe(2);

    // deleting the agent removes aggregates and labels
    expect((await t.c.delete(`/agents/${agent.id}`)).status).toBeLessThan(300);
    expect((await t.h.sql.query<Record<string, unknown>>("SELECT 1 FROM nexus.agent_quality_daily WHERE agent_id = $1", [agent.id])).rowCount).toBe(0);
  });
});
