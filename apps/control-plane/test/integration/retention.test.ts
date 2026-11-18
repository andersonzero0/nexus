import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import type { ExecutionEvent } from "@nexus/contracts";
import type { TestApiClient } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BLOB_STORE, type BlobStore } from "../../src/infra/blob/blob-store.js";
import { RetentionService } from "../../src/modules/executions/retention.service.js";
import { startHarness, type Harness } from "../helpers/app-harness.js";
import { claimAndStartStep, createAgent, loggedInClient, scriptedProvider, submit } from "../helpers/scenario.js";

/**
 * T212 (US6, FR-053/054): retention deadlines for visual captures, model captures and whole executions; a blob's file is
 * removed before its row; orphans are swept; `DELETE /executions/:id` removes history but keeps audit records.
 */
let h: Harness;
let c: TestApiClient;
let agentId: string;
let blobs: BlobStore;

const run = async (): Promise<ReturnType<RetentionService["run"]>> => h.app.get(RetentionService).run();
const count = async (sql: string, args: unknown[] = []): Promise<number> => Number((await h.sql.query<{ n: string }>(sql, args)).rows[0]?.n ?? 0);
const blobFile = async (id: string): Promise<string> => join(h.dataDir, "blobs", (await h.sql.query<{ storage_key: string }>("SELECT storage_key FROM nexus.blobs WHERE id = $1", [id])).rows[0]?.storage_key ?? "missing");

/** A finished execution with one step, one model capture, one stored tool output and one visual capture. */
async function finishedRun(): Promise<{ id: string; stepId: string; captureBlob: string; outputBlob: string; visualBlob: string; captureId: string }> {
  const id = await submit(c, agentId, "retention run");
  const { bundle, stepId } = await claimAndStartStep(h, id);
  await h.internal("POST", `/executions/${id}/steps/${stepId}/complete`, { stopReason: "end_turn", modelIdUsed: "scripted-1", usage: { inputTokens: 3, outputTokens: 2 }, capture: { request: { q: 1 }, response: { a: 2 } } }, bundle.executionToken);
  await h.internal("POST", `/executions/${id}/finish`, { outcome: "completed", result: "ok" }, bundle.executionToken);
  const captureBlob = (await h.sql.query<{ capture_blob_id: string }>("SELECT capture_blob_id FROM nexus.execution_steps WHERE id = $1", [stepId])).rows[0]?.capture_blob_id ?? "";
  const out = await blobs.put({ kind: "tool_output", contentType: "text/plain", data: Buffer.from("big output") });
  await h.sql.query(
    `INSERT INTO nexus.tool_invocations (id, execution_id, step_id, tool_call_id, idempotency_key, tool_key, params, status, result_blob_id, ended_at)
     VALUES (gen_random_uuid(), $1, $2, 'o1', $3, 'clock.now', '{}'::jsonb, 'succeeded', $4, now())`,
    [id, stepId, `${id}:o1`, out.id],
  );
  const visual = await blobs.put({ kind: "visual_capture", contentType: "image/webp", data: Buffer.from("not-really-a-webp"), deleteAfter: new Date(Date.now() + 86_400_000) });
  const resourceId = await anyResource();
  const captureId = (
    await h.sql.query<{ id: string }>(
      `INSERT INTO nexus.visual_captures (id, execution_id, resource_id, phase, blob_id, width, height, delete_after)
       VALUES (gen_random_uuid(), $1, $2, 'after_action', $3, 10, 10, now() + interval '1 day') RETURNING id`,
      [id, resourceId, visual.id],
    )
  ).rows[0]?.id ?? "";
  return { id, stepId, captureBlob, outputBlob: out.id, visualBlob: visual.id, captureId };
}

let resourceCache: string | undefined;
async function anyResource(): Promise<string> {
  if (resourceCache) return resourceCache;
  resourceCache = (await h.sql.query<{ id: string }>("SELECT id FROM nexus.resources LIMIT 1")).rows[0]?.id;
  if (!resourceCache) {
    resourceCache = (
      await h.sql.query<{ id: string }>(
        `INSERT INTO nexus.resources (id, owner_id, type, name, origin_kind, status, config)
         SELECT gen_random_uuid(), id, 'terminal', 'retention-res', 'manual', 'available', '{}'::jsonb FROM nexus.local_users LIMIT 1 RETURNING id`,
      )
    ).rows[0]?.id;
  }
  return resourceCache ?? "";
}

beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
  c = await loggedInClient(h);
  agentId = (await createAgent(c, await scriptedProvider(c))).id;
  blobs = h.app.get<BlobStore>(BLOB_STORE);
}, 180_000);
afterAll(async () => {
  await h.stop();
});

describe("retention deadlines", () => {
  it("removes expired visual captures (file first, then rows) and keeps the unexpired ones", async () => {
    const keep = await finishedRun();
    const gone = await finishedRun();
    await h.sql.query("UPDATE nexus.visual_captures SET delete_after = now() - interval '1 minute' WHERE id = $1", [gone.captureId]);
    await h.sql.query("UPDATE nexus.blobs SET delete_after = now() - interval '1 minute' WHERE id = $1", [gone.visualBlob]);
    const file = await blobFile(gone.visualBlob);
    expect(existsSync(file)).toBe(true);

    const result = await run();
    expect(result.visualCaptures).toBe(1);
    expect(existsSync(file)).toBe(false);
    expect(await count("SELECT count(*) AS n FROM nexus.visual_captures WHERE id = $1", [gone.captureId])).toBe(0);
    expect(await count("SELECT count(*) AS n FROM nexus.blobs WHERE id = $1", [gone.visualBlob])).toBe(0);
    expect(await count("SELECT count(*) AS n FROM nexus.visual_captures WHERE id = $1", [keep.captureId])).toBe(1);
    expect(existsSync(await blobFile(keep.visualBlob))).toBe(true);
    // the execution itself and its events are untouched by a visual-capture deadline
    expect(await count("SELECT count(*) AS n FROM nexus.executions WHERE id = $1", [gone.id])).toBe(1);
  });

  it("removes expired model captures: the step stays, its capture is gone and the endpoint answers 404", async () => {
    const r = await finishedRun();
    await h.sql.query("UPDATE nexus.blobs SET delete_after = now() - interval '1 minute' WHERE id = $1", [r.captureBlob]);
    const file = await blobFile(r.captureBlob);
    const result = await run();
    expect(result.modelCaptures).toBeGreaterThanOrEqual(1);
    expect(existsSync(file)).toBe(false);
    expect(await count("SELECT count(*) AS n FROM nexus.execution_steps WHERE id = $1 AND capture_blob_id IS NULL", [r.stepId])).toBe(1);
    expect((await c.get(`/executions/${r.id}/steps/${r.stepId}/model-capture`)).status).toBe(404);
  });

  it("an expired model capture is no longer served even before the sweep runs", async () => {
    const r = await finishedRun();
    await h.sql.query("UPDATE nexus.blobs SET delete_after = now() - interval '1 minute' WHERE id = $1", [r.captureBlob]);
    // the deadline alone hides it; the sweep only reclaims the space
    expect((await c.get(`/executions/${r.id}/steps/${r.stepId}/model-capture`)).status).toBe(404);
  });

  it("deletes whole executions past retention_execution_days (events, steps, captures, blobs) but never active ones, and keeps audit", async () => {
    expect((await c.patch("/settings", { retention_execution_days: 7 })).status).toBe(200);
    const old = await finishedRun();
    const fresh = await finishedRun();
    const active = await submit(c, agentId, "still running");
    await claimAndStartStep(h, active, "runner-retention");
    await h.sql.query("UPDATE nexus.executions SET ended_at = now() - interval '8 days' WHERE id = $1", [old.id]);
    await h.sql.query("UPDATE nexus.executions SET created_at = now() - interval '30 days' WHERE id = $1", [active]);
    const files = await Promise.all([old.captureBlob, old.outputBlob, old.visualBlob].map(blobFile));
    const auditBefore = await count("SELECT count(*) AS n FROM nexus.audit_records WHERE execution_id = $1", [old.id]);
    expect(auditBefore).toBeGreaterThan(0);

    const result = await run();
    expect(result.executions).toBeGreaterThanOrEqual(1);
    for (const t of ["execution_events", "execution_steps", "tool_invocations", "transcript_entries", "visual_captures"]) {
      expect(await count(`SELECT count(*) AS n FROM nexus.${t} WHERE execution_id = $1`, [old.id])).toBe(0);
    }
    expect(await count("SELECT count(*) AS n FROM nexus.executions WHERE id = $1", [old.id])).toBe(0);
    for (const f of files) expect(existsSync(f)).toBe(false);
    expect(await count("SELECT count(*) AS n FROM nexus.blobs WHERE id = ANY($1)", [[old.captureBlob, old.outputBlob, old.visualBlob]])).toBe(0);
    expect((await c.get(`/executions/${old.id}`)).status).toBe(404);

    expect(await count("SELECT count(*) AS n FROM nexus.audit_records WHERE execution_id = $1", [old.id])).toBeGreaterThanOrEqual(auditBefore);
    expect(await count("SELECT count(*) AS n FROM nexus.audit_records WHERE execution_id = $1 AND action = 'execution.deleted'", [old.id])).toBe(1);

    expect((await c.get(`/executions/${fresh.id}`)).status).toBe(200);
    expect((await c.get(`/executions/${active}`)).status).toBe(200); // old but not finished
    expect((await c.patch("/settings", { retention_execution_days: null })).status).toBe(200);
  });

  it("never deletes executions when no execution retention is configured", async () => {
    const r = await finishedRun();
    await h.sql.query("UPDATE nexus.executions SET ended_at = now() - interval '900 days' WHERE id = $1", [r.id]);
    await run();
    expect((await c.get(`/executions/${r.id}`)).status).toBe(200);
  });

  it("honours an execution's own delete_after deadline", async () => {
    const r = await finishedRun();
    await h.sql.query("UPDATE nexus.executions SET delete_after = now() - interval '1 minute' WHERE id = $1", [r.id]);
    await run();
    expect((await c.get(`/executions/${r.id}`)).status).toBe(404);
  });

  it("is idempotent: a second run finds nothing to do", async () => {
    const first = await run();
    expect(first.executions + first.visualCaptures + first.modelCaptures).toBeGreaterThanOrEqual(0);
    const second = await run();
    expect(second).toMatchObject({ executions: 0, visualCaptures: 0, modelCaptures: 0 });
  });
});

describe("orphans", () => {
  it("removes files without a row and rows whose file vanished (a crash between 'file' and 'row')", async () => {
    const stray = join(h.dataDir, "blobs", "tool_output", "2020", "01");
    mkdirSync(stray, { recursive: true });
    writeFileSync(join(stray, "stray-file"), "nobody owns me");
    const b = await blobs.put({ kind: "tool_output", contentType: "text/plain", data: Buffer.from("half-deleted") });
    const file = await blobFile(b.id);
    // simulate the crash: the file was removed, the row was not
    (await import("node:fs")).rmSync(file);

    const result = await run();
    expect(result.orphanFiles).toBeGreaterThanOrEqual(1);
    expect(result.orphanRows).toBeGreaterThanOrEqual(1);
    expect(existsSync(join(stray, "stray-file"))).toBe(false);
    expect(await count("SELECT count(*) AS n FROM nexus.blobs WHERE id = $1", [b.id])).toBe(0);
    expect(readdirSync(stray)).not.toContain("stray-file");
  });
});

describe("DELETE /executions/:id", () => {
  it("refuses an execution that is not finished (409) and removes a finished one (204) while keeping audit records", async () => {
    const live = await submit(c, agentId, "live");
    const refused = await c.delete(`/executions/${live}`);
    expect(refused.status).toBe(409);
    expect((await c.get(`/executions/${live}`)).status).toBe(200);

    const r = await finishedRun();
    const files = await Promise.all([r.captureBlob, r.outputBlob, r.visualBlob].map(blobFile));
    const events = (await c.get<ExecutionEvent[]>(`/executions/${r.id}/events`)).body;
    expect(events.length).toBeGreaterThan(0);
    const res = await c.delete(`/executions/${r.id}`);
    expect(res.status).toBe(204);
    expect((await c.get(`/executions/${r.id}`)).status).toBe(404);
    expect((await c.get(`/executions/${r.id}/events`)).status).toBe(404);
    for (const f of files) expect(existsSync(f)).toBe(false);
    expect(await count("SELECT count(*) AS n FROM nexus.audit_records WHERE execution_id = $1 AND action = 'execution.submitted'", [r.id])).toBe(1);
    expect(await count("SELECT count(*) AS n FROM nexus.audit_records WHERE execution_id = $1 AND action = 'execution.deleted' AND actor_kind = 'user'", [r.id])).toBe(1);
    expect((await c.delete(`/executions/${r.id}`)).status).toBe(404);
    expect((await c.delete("/executions/not-a-uuid")).status).toBe(400);
  });

  it("deletes a cancelled and an interrupted execution too", async () => {
    const a = await submit(c, agentId, "to cancel");
    await c.post(`/executions/${a}/cancel`);
    expect((await c.delete(`/executions/${a}`)).status).toBe(204);
    const b = await submit(c, agentId, "to interrupt");
    await h.sql.query("UPDATE nexus.executions SET state = 'interrupted', ended_at = now() WHERE id = $1", [b]);
    expect((await c.delete(`/executions/${b}`)).status).toBe(204);
  });
});

describe("pnpm nexus retention:run", () => {
  it("runs the same sweep from the command line and prints a summary", async () => {
    const r = await finishedRun();
    await h.sql.query("UPDATE nexus.executions SET delete_after = now() - interval '1 minute' WHERE id = $1", [r.id]);
    const cli = spawnSync("npx", ["tsx", "src/cli.ts", "retention:run"], {
      cwd: join(import.meta.dirname, "..", ".."),
      env: { ...process.env, DATABASE_URL: h.postgres.url, REDIS_URL: "redis://127.0.0.1:1", NEXUS_DATA: h.dataDir, NEXUS_LOG_LEVEL: "silent" },
      encoding: "utf8",
      timeout: 60_000,
    });
    expect(cli.status).toBe(0);
    expect(cli.stdout).toMatch(/executions:\s*1/);
    expect((await c.get(`/executions/${r.id}`)).status).toBe(404);
    const bad = spawnSync("npx", ["tsx", "src/cli.ts", "nope"], { cwd: join(import.meta.dirname, "..", ".."), env: { ...process.env, DATABASE_URL: h.postgres.url, REDIS_URL: "redis://127.0.0.1:1" }, encoding: "utf8", timeout: 60_000 });
    expect(bad.status).not.toBe(0);
  });
});
