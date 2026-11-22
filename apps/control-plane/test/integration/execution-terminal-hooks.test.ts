import type { ExecutionDetail } from "@nexus/contracts";
import type { TestApiClient } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LifecycleService } from "../../src/modules/executions/lifecycle.service.js";
import { RecoveryService } from "../../src/modules/executions/recovery.service.js";
import { startHarness, type Harness } from "../helpers/app-harness.js";
import { claimAndStartStep, createAgent, loggedInClient, scriptedProvider, submit } from "../helpers/scenario.js";

/** T009: the terminal hook runs inside the terminal-state transaction for every way an execution can end. */

let h: Harness;
let c: TestApiClient;
let provider: Awaited<ReturnType<typeof scriptedProvider>>;
const seen: Array<{ id: string; state: string; inTx: boolean }> = [];
const failFor = new Set<string>();

beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
  c = await loggedInClient(h);
  provider = await scriptedProvider(c);
  h.app.get(LifecycleService).registerTerminalHook((_ctx, row) => {
    // the hook sees the terminal row and shares its transaction: a throw here rolls the transition back
    seen.push({ id: row.id, state: row.state, inTx: true });
    if (failFor.has(row.id)) return Promise.reject(new Error("hook failed on purpose"));
    return Promise.resolve();
  });
}, 180_000);
afterAll(async () => {
  await (h as Harness | undefined)?.stop();
});

const detail = async (id: string): Promise<ExecutionDetail> => (await c.get<ExecutionDetail>(`/executions/${id}`)).body;
const stateOf = (id: string): string | undefined => seen.find((s) => s.id === id)?.state;
const agent = async (over: Record<string, unknown> = {}) => createAgent(c, provider, { toolKeys: ["clock.now"], ...over });

describe("terminal hook registry", () => {
  it("runs for finish (completed)", async () => {
    const id = await submit(c, (await agent()).id);
    const { bundle } = await claimAndStartStep(h, id);
    const r = await h.internal("POST", `/executions/${id}/finish`, { outcome: "completed", result: "done" }, bundle.executionToken);
    expect(r.status).toBeLessThan(300);
    expect(stateOf(id)).toBe("completed");
    expect((await detail(id)).state).toBe("completed");
  });

  it("runs for finish (failed)", async () => {
    const id = await submit(c, (await agent()).id);
    const { bundle } = await claimAndStartStep(h, id);
    await h.internal("POST", `/executions/${id}/finish`, { outcome: "failed", error: { code: "RUNTIME_ERROR", message: "boom" } }, bundle.executionToken);
    expect(stateOf(id)).toBe("failed");
  });

  it("runs for a cancel", async () => {
    const id = await submit(c, (await agent()).id);
    expect((await c.post(`/executions/${id}/cancel`)).status).toBeLessThan(300);
    expect(stateOf(id)).toBe("cancelled");
  });

  it("runs when a limit is reached", async () => {
    const id = await submit(c, (await agent({ limits: { maxSteps: 1 } })).id);
    const { bundle, stepId } = await claimAndStartStep(h, id);
    const done = await h.internal("POST", `/executions/${id}/steps/${stepId}/complete`, { stopReason: "tool_use", modelIdUsed: "scripted-1", usage: { inputTokens: 1, outputTokens: 1 } }, bundle.executionToken);
    expect(done.status).toBe(200);
    expect(stateOf(id)).toBe("failed");
    expect((await detail(id)).error?.code).toBe("LIMIT_REACHED");
  });

  it("runs for a recovery interruption", async () => {
    const id = await submit(c, (await agent()).id);
    await claimAndStartStep(h, id);
    await h.sql.query("UPDATE nexus.executions SET runner_lease_expires_at = now() - interval '1 minute' WHERE id = $1", [id]);
    expect(await h.app.get(RecoveryService).sweep()).toBeGreaterThanOrEqual(1);
    expect(stateOf(id)).toBe("interrupted");
  });

  it("a hook that throws rolls the terminal transition back", async () => {
    const id = await submit(c, (await agent()).id);
    const { bundle } = await claimAndStartStep(h, id);
    failFor.add(id);
    const r = await h.internal("POST", `/executions/${id}/finish`, { outcome: "completed", result: "done" }, bundle.executionToken);
    expect(r.status).toBeGreaterThanOrEqual(500);
    failFor.delete(id);
    const after = await detail(id);
    expect(["initializing", "running"]).toContain(after.state);
    expect(after.result).toBeNull();
    // the same finish succeeds once the hook stops failing
    const retry = await h.internal("POST", `/executions/${id}/finish`, { outcome: "completed", result: "done" }, bundle.executionToken);
    expect(retry.status).toBeLessThan(300);
    expect((await detail(id)).state).toBe("completed");
  });
});
