import type { ExecutionDetail, ExecutionEvent, Page, ExecutionSummary, ToolCallResponse } from "@nexus/contracts";
import type { TestApiClient } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RecoveryService } from "../../src/modules/executions/recovery.service.js";
import { startHarness, type Harness } from "../helpers/app-harness.js";
import { PASSPHRASE, claimAndStartStep, createAgent, loggedInClient, scriptedProvider, submit } from "../helpers/scenario.js";

/**
 * T210 / SC-009: when the control plane and the runtime die mid-run (`kill -9`), the execution is found `interrupted` after
 * the next start, everything recorded before the crash is still inspectable, a tool call that was running is marked
 * `outcome_unknown`, and nothing is ever executed a second time.
 */
let h: Harness;
let c: TestApiClient;
let agentId: string;

const past = "now() - interval '1 minute'";
const futureLease = "now() + interval '10 minutes'";

const insertExecuting = async (executionId: string, stepId: string, key: string, safe: boolean): Promise<string> =>
  (
    await h.sql.query<{ id: string }>(
      `INSERT INTO nexus.tool_invocations (id, execution_id, step_id, tool_call_id, idempotency_key, tool_key, params, status, decision, safe_to_retry, started_at)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, 'clock.now', '{}'::jsonb, 'executing', 'allowed', $5, now()) RETURNING id`,
      [executionId, stepId, key, `${executionId}:${key}`, safe],
    )
  ).rows[0]?.id ?? "";

const events = async (id: string): Promise<ExecutionEvent[]> => (await c.get<ExecutionEvent[]>(`/executions/${id}/events?limit=1000`)).body;
const detail = async (id: string): Promise<ExecutionDetail> => (await c.get<ExecutionDetail>(`/executions/${id}`)).body;
const status = async (invId: string): Promise<string> => (await h.sql.query<{ status: string }>("SELECT status FROM nexus.tool_invocations WHERE id = $1", [invId])).rows[0]?.status ?? "gone";

const relogin = async (): Promise<void> => {
  c = h.client();
  const r = await c.post("/auth/login", { passphrase: PASSPHRASE });
  if (r.status >= 300) throw new Error(`login failed: ${String(r.status)}`);
};

beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
  c = await loggedInClient(h);
  agentId = (await createAgent(c, await scriptedProvider(c))).id;
});
afterAll(async () => {
  await h.stop();
});

describe("restart recovery (SC-009)", () => {
  it("marks a run whose runner vanished interrupted, keeps every earlier event, and marks the running call outcome_unknown", async () => {
    const exec = await submit(c, agentId);
    const { bundle, stepId } = await claimAndStartStep(h, exec);
    // a call that finished before the crash …
    const done = await h.internal<ToolCallResponse>("POST", `/executions/${exec}/tool-calls`, { idempotencyKey: `${exec}:done`, stepId, toolCallId: "done", toolKey: "clock.now", input: {} }, bundle.executionToken);
    expect(done.body.status).toBe("succeeded");
    // … and two that were executing when the processes were killed
    const unsafe = await insertExecuting(exec, stepId, "w1", false);
    const safe = await insertExecuting(exec, stepId, "w2", true);
    const before = await events(exec);
    expect(before.length).toBeGreaterThan(3);

    // kill -9: the runner stops heartbeating, so its lease runs out while the platform is down
    await h.sql.query(`UPDATE nexus.executions SET runner_lease_expires_at = ${past} WHERE id = $1`, [exec]);
    await h.restart();
    await relogin();

    const d = await detail(exec);
    expect(d.state).toBe("interrupted");
    expect(d.endedAt).not.toBeNull();
    expect(await status(unsafe)).toBe("outcome_unknown");
    expect(await status(safe)).toBe("outcome_unknown");

    const after = await events(exec);
    // prior history intact and in order
    expect(after.slice(0, before.length).map((e) => `${String(e.seq)}:${e.type}`)).toEqual(before.map((e) => `${String(e.seq)}:${e.type}`));
    expect(after.map((e) => e.seq)).toEqual(after.map((_, i) => i + 1));
    const unknown = after.filter((e) => e.type === "tool.outcome_unknown");
    expect(unknown.map((e) => (e.payload).safeToRetry).sort()).toEqual([false, true]);
    expect(unknown.every((e) => e.toolInvocationId !== undefined)).toBe(true);
    const state = after.filter((e) => e.type === "execution.state_changed").at(-1);
    expect(state?.payload).toMatchObject({ to: "interrupted" });

    // the tool invocation list shows the unknown outcomes (SC-009: visible, never silently dropped)
    const list = (await c.get<Array<{ id: string; status: string; error: { code: string } | null }>>(`/executions/${exec}/tool-invocations`)).body;
    expect(list.filter((i) => i.status === "outcome_unknown")).toHaveLength(2);
  });

  it("never re-executes anything: the old runner's token is dead and no new tool.executing event appears", async () => {
    const exec = await submit(c, agentId);
    const { bundle, stepId } = await claimAndStartStep(h, exec, "runner-zombie");
    const inv = await insertExecuting(exec, stepId, "dup", false);
    await h.sql.query(`UPDATE nexus.executions SET runner_lease_expires_at = ${past} WHERE id = $1`, [exec]);
    expect(await h.app.get(RecoveryService).sweep()).toBeGreaterThanOrEqual(1);
    const executingBefore = (await events(exec)).filter((e) => e.type === "tool.executing").length;

    // a zombie runner that comes back replays the call with the same idempotency key
    const replay = await h.internal("POST", `/executions/${exec}/tool-calls`, { idempotencyKey: `${exec}:dup`, stepId, toolCallId: "dup", toolKey: "clock.now", input: {} }, bundle.executionToken);
    expect(replay.status).toBe(401);
    // and a continue job cannot claim a terminal run
    const claim = await h.internal("POST", `/executions/${exec}/claim`, { runnerId: "runner-2", jobKind: "continue" }, h.runtimeToken);
    expect(claim.status).toBeGreaterThanOrEqual(400);

    expect(await status(inv)).toBe("outcome_unknown");
    expect((await events(exec)).filter((e) => e.type === "tool.executing")).toHaveLength(executingBefore);
    expect((await detail(exec)).state).toBe("interrupted");
  });

  it("leaves alone a run whose runner is still alive, a run waiting for a continue job, and finished runs", async () => {
    const live = await submit(c, agentId);
    await claimAndStartStep(h, live, "runner-live");
    await h.sql.query(`UPDATE nexus.executions SET runner_lease_expires_at = ${futureLease} WHERE id = $1`, [live]);

    const waiting = await submit(c, agentId);
    await claimAndStartStep(h, waiting, "runner-held");
    await h.sql.query("UPDATE nexus.executions SET runner_id = NULL, runner_lease_expires_at = NULL, execution_token_hash = NULL WHERE id = $1", [waiting]);

    const queued = await submit(c, agentId);
    await h.app.get(RecoveryService).sweep();

    expect((await detail(live)).state).toBe("running");
    expect((await detail(waiting)).state).toBe("running");
    expect((await detail(queued)).state).toBe("queued");
  });

  it("an interrupted run stays out of the active set and 100% of earlier runs remain inspectable after the restart", async () => {
    const ids = (await c.get<Page<ExecutionSummary>>("/executions?limit=200")).body.items.map((e) => e.id);
    expect(ids.length).toBeGreaterThanOrEqual(5);
    await h.restart();
    await relogin();
    for (const id of ids) {
      expect((await c.get(`/executions/${id}`)).status).toBe(200);
      const evs = await events(id);
      expect(evs.length).toBeGreaterThan(0);
      expect(evs.map((e) => e.seq)).toEqual(evs.map((_, i) => i + 1));
    }
    const interrupted = (await c.get<Page<ExecutionSummary>>("/executions?state=interrupted")).body.items;
    expect(interrupted.length).toBeGreaterThanOrEqual(2);
  });

  it("a graceful restart with a fresh lease does not interrupt a healthy run", async () => {
    const exec = await submit(c, agentId);
    await claimAndStartStep(h, exec, "runner-healthy");
    await h.restart();
    await relogin();
    expect((await detail(exec)).state).toBe("running");
  });
});
