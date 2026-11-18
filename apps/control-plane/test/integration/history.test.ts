import type { AuditRecord, ExecutionStep, ModelCapture, Page, ExecutionSummary, ToolOutput } from "@nexus/contracts";
import type { TestApiClient } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BLOB_STORE, type BlobStore } from "../../src/infra/blob/blob-store.js";
import { startHarness, type Harness } from "../helpers/app-harness.js";
import { claimAndStartStep, createAgent, loggedInClient, scriptedProvider, submit } from "../helpers/scenario.js";

/**
 * T211 (US6, FR-052..FR-055): filtered, paginated history and the detail endpoints that make a failed run diagnosable
 * without raw logs: full bounded tool output and redacted model captures.
 */
let h: Harness;
let c: TestApiClient;
let agentA: string;
let agentB: string;

const SECRET = "sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

interface Finished {
  readonly id: string;
  readonly stepId: string;
  readonly token: string;
}

/** Plays a full runner: claim → step → (optional capture) → complete → finish. */
async function runTo(agent: string, outcome: "completed" | "failed", opts: { capture?: boolean; task?: string } = {}): Promise<Finished> {
  const id = await submit(c, agent, opts.task ?? `task ${Math.random().toString(36).slice(2, 7)}`);
  const { bundle, stepId } = await claimAndStartStep(h, id);
  const done = await h.internal("POST", `/executions/${id}/steps/${stepId}/complete`, {
    stopReason: "end_turn",
    modelIdUsed: "scripted-1",
    usage: { inputTokens: 12, outputTokens: 7 },
    ...(opts.capture ? { capture: { request: { messages: [{ role: "user", content: `use key ${SECRET}` }] }, response: { content: [{ type: "text", text: "ok" }] } } } : {}),
  }, bundle.executionToken);
  expect(done.status).toBe(200);
  const fin = await h.internal("POST", `/executions/${id}/finish`, outcome === "completed" ? { outcome, result: "all done" } : { outcome, error: { code: "PROVIDER_ERROR", message: "the model call failed" } }, bundle.executionToken);
  expect(fin.status).toBeLessThan(300);
  return { id, stepId, token: bundle.executionToken };
}

beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
  c = await loggedInClient(h);
  const provider = await scriptedProvider(c);
  agentA = (await createAgent(c, provider, { name: "alpha" })).id;
  agentB = (await createAgent(c, provider, { name: "beta" })).id;
}, 180_000);
afterAll(async () => {
  await h.stop();
});

describe("history filters and pagination", () => {
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    ids.a1 = (await runTo(agentA, "completed")).id;
    ids.a2 = (await runTo(agentA, "failed")).id;
    ids.b1 = (await runTo(agentB, "completed")).id;
    ids.b2 = await submit(c, agentB, "to cancel");
    expect((await c.post(`/executions/${ids.b2}/cancel`)).status).toBe(202);
    // spread the creation dates so the date-range filter has something to cut
    await h.sql.query("UPDATE nexus.executions SET created_at = now() - interval '10 days' WHERE id = $1", [ids.a1]);
    await h.sql.query("UPDATE nexus.executions SET created_at = now() - interval '5 days' WHERE id = $1", [ids.a2]);
    await h.sql.query("UPDATE nexus.executions SET created_at = now() - interval '2 days' WHERE id = $1", [ids.b1]);
  });

  const list = async (q: string): Promise<Page<ExecutionSummary>> => (await c.get<Page<ExecutionSummary>>(`/executions${q}`)).body;
  const idsOf = (p: Page<ExecutionSummary>): string[] => p.items.map((i) => i.id).sort();

  it("filters by agent", async () => {
    expect(idsOf(await list(`?agentId=${agentA}`))).toEqual([ids.a1, ids.a2].sort());
    expect(idsOf(await list(`?agentId=${agentB}`))).toEqual([ids.b1, ids.b2].sort());
  });

  it("filters by status, distinguishing completed, failed and cancelled", async () => {
    expect(idsOf(await list("?state=failed"))).toEqual([ids.a2]);
    expect(idsOf(await list("?state=cancelled"))).toEqual([ids.b2]);
    expect(idsOf(await list("?state=completed"))).toEqual([ids.a1, ids.b1].sort());
  });

  it("filters by date range (inclusive) and combines filters", async () => {
    const day = (n: number): string => new Date(Date.now() - n * 86_400_000).toISOString();
    expect(idsOf(await list(`?from=${encodeURIComponent(day(6))}&to=${encodeURIComponent(day(3))}`))).toEqual([ids.a2]);
    expect(idsOf(await list(`?agentId=${agentA}&state=completed`))).toEqual([ids.a1]);
    expect(idsOf(await list(`?from=${encodeURIComponent(day(1))}`))).toEqual([ids.b2]);
  });

  it("paginates newest first with a stable cursor and never repeats or skips a row", async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 10; i++) {
      const page: Page<ExecutionSummary> = await list(`?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      seen.push(...page.items.map((x) => x.id));
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    expect(seen).toEqual([ids.b2, ids.b1, ids.a2, ids.a1]);
    expect((await c.get("/executions?cursor=not-a-cursor")).status).toBe(400);
  });

  it("reports duration and cost for finished runs", async () => {
    const done = (await list(`?agentId=${agentA}&state=completed`)).items[0];
    expect(done?.durationMs).not.toBeNull();
    expect(done?.endedAt).not.toBeNull();
  });
});

describe("detail endpoints", () => {
  it("serves the steps with a capture flag and the model capture, with secrets redacted", async () => {
    const run = await runTo(agentA, "completed", { capture: true });
    const steps = (await c.get<ExecutionStep[]>(`/executions/${run.id}/steps`)).body;
    expect(steps).toHaveLength(1);
    expect(steps[0]?.captureAvailable).toBe(true);
    const cap = await c.get<ModelCapture>(`/executions/${run.id}/steps/${run.stepId}/model-capture`);
    expect(cap.status).toBe(200);
    expect(cap.body.stepId).toBe(run.stepId);
    expect(cap.body.usage).toMatchObject({ inputTokens: 12, outputTokens: 7 });
    expect(JSON.stringify(cap.body)).not.toContain(SECRET);
    expect(JSON.stringify(cap.body.request)).toContain("[REDACTED]");
  });

  it("answers 404 for a model capture that was never stored, belongs to another step, or is unknown", async () => {
    const plain = await runTo(agentA, "completed");
    expect((await c.get(`/executions/${plain.id}/steps/${plain.stepId}/model-capture`)).status).toBe(404);
    const other = await runTo(agentA, "completed", { capture: true });
    expect((await c.get(`/executions/${plain.id}/steps/${other.stepId}/model-capture`)).status).toBe(404);
    expect((await c.get(`/executions/${plain.id}/steps/00000000-0000-4000-8000-000000000000/model-capture`)).status).toBe(404);
  });

  it("drops captures when capture is switched off, and keeps them off for new runs", async () => {
    const run = await runTo(agentA, "completed", { capture: true });
    expect((await c.get(`/executions/${run.id}/steps/${run.stepId}/model-capture`)).status).toBe(200);
    expect((await c.patch("/settings", { model_capture_enabled: false })).status).toBe(200);
    expect((await c.get(`/executions/${run.id}/steps/${run.stepId}/model-capture`)).status).toBe(404);
    const next = await runTo(agentA, "completed", { capture: true });
    expect((await c.get<ExecutionStep[]>(`/executions/${next.id}/steps`)).body[0]?.captureAvailable).toBe(false);
    expect((await c.patch("/settings", { model_capture_enabled: true })).status).toBe(200);
  });

  it("returns 404 once the capture blob has expired and been swept", async () => {
    const run = await runTo(agentA, "completed", { capture: true });
    const blobId = (await h.sql.query<{ capture_blob_id: string }>("SELECT capture_blob_id FROM nexus.execution_steps WHERE id = $1", [run.stepId])).rows[0]?.capture_blob_id ?? "";
    await h.app.get<BlobStore>(BLOB_STORE).delete(blobId);
    expect((await c.get(`/executions/${run.id}/steps/${run.stepId}/model-capture`)).status).toBe(404);
  });

  it("serves the full bounded tool output beyond the 32 KB the model saw, and falls back to the stored summary", async () => {
    const run = await runTo(agentA, "completed");
    const big = `${"line of output\n".repeat(5000)}END-OF-OUTPUT`;
    const blob = await h.app.get<BlobStore>(BLOB_STORE).put({ kind: "tool_output", contentType: "text/plain; charset=utf-8", data: Buffer.from(big) });
    const insert = async (key: string, resultBlob: string | null, summary: unknown, truncated: boolean): Promise<string> =>
      (
        await h.sql.query<{ id: string }>(
          `INSERT INTO nexus.tool_invocations (id, execution_id, step_id, tool_call_id, idempotency_key, tool_key, params, status, result_summary, truncated, result_blob_id, ended_at)
           VALUES (gen_random_uuid(), $1, $2, $3, $4, 'clock.now', '{}'::jsonb, 'succeeded', $5::jsonb, $6, $7, now()) RETURNING id`,
          [run.id, run.stepId, key, `${run.id}:${key}`, JSON.stringify(summary), truncated, resultBlob],
        )
      ).rows[0]?.id ?? "";
    const withBlob = await insert("big", blob.id, [{ type: "text", text: "short view…" }], true);
    const noBlob = await insert("small", null, [{ type: "text", text: "tiny" }], false);

    const full = await c.get<ToolOutput>(`/executions/${run.id}/tool-invocations/${withBlob}/output`);
    expect(full.status).toBe(200);
    expect(full.body.text.endsWith("END-OF-OUTPUT")).toBe(true);
    expect(full.body.sizeBytes).toBe(Buffer.byteLength(big));
    expect(full.body.truncatedForModel).toBe(true);
    const small = await c.get<ToolOutput>(`/executions/${run.id}/tool-invocations/${noBlob}/output`);
    expect(small.body).toMatchObject({ text: "tiny", truncatedForModel: false });

    expect((await c.get(`/executions/${run.id}/tool-invocations/00000000-0000-4000-8000-000000000000/output`)).status).toBe(404);
    const other = await runTo(agentA, "completed");
    expect((await c.get(`/executions/${other.id}/tool-invocations/${withBlob}/output`)).status).toBe(404);
  });

  it("shows a failed run's error without raw logs", async () => {
    const run = await runTo(agentA, "failed");
    const d = (await c.get<{ state: string; error: { code: string; message: string } | null }>(`/executions/${run.id}`)).body;
    expect(d.state).toBe("failed");
    expect(d.error).toMatchObject({ code: "PROVIDER_ERROR" });
  });
});

describe("GET /audit-records (FR-056)", () => {
  const audit = async (q = ""): Promise<Page<AuditRecord>> => (await c.get<Page<AuditRecord>>(`/audit-records${q}`)).body;

  it("lists the trail newest first and filters by exact action or by prefix", async () => {
    const all = await audit("?limit=200");
    expect(all.items.length).toBeGreaterThan(5);
    const times = all.items.map((r) => Date.parse(r.at));
    expect([...times].sort((a, b) => b - a)).toEqual(times);

    const submitted = await audit("?action=execution.submitted&limit=200");
    expect(submitted.items.length).toBeGreaterThan(0);
    expect(submitted.items.every((r) => r.action === "execution.submitted")).toBe(true);
    const prefixed = await audit("?action=execution.*&limit=200");
    expect(prefixed.items.every((r) => r.action.startsWith("execution."))).toBe(true);
    expect(prefixed.items.length).toBeGreaterThanOrEqual(submitted.items.length);
    expect((await audit("?action=nothing.like.this")).items).toEqual([]);
  });

  it("filters by date range and paginates without repeats", async () => {
    const future = encodeURIComponent(new Date(Date.now() + 86_400_000).toISOString());
    expect((await audit(`?from=${future}`)).items).toEqual([]);
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 100; i++) {
      const page: Page<AuditRecord> = await audit(`?limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      seen.push(...page.items.map((r) => r.id));
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.length).toBe((await audit("?limit=200")).items.length);
    expect((await c.get("/audit-records?cursor=zzz")).status).toBe(400);
  });

  it("requires a session and exposes no secrets", async () => {
    expect((await h.client().get("/audit-records")).status).toBe(401);
    expect(JSON.stringify(await audit("?limit=200"))).not.toContain(SECRET);
  });
});
