import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { createConversation, waitForIdle } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RetentionService } from "../../src/modules/executions/retention.service.js";
import { startConversationHarness, type ConversationHarness } from "../helpers/conversation-harness.js";
import { submit } from "../helpers/scenario.js";

let t: ConversationHarness;
beforeAll(async () => {
  t = await startConversationHarness();
}, 240_000);
afterAll(async () => {
  await (t as ConversationHarness | undefined)?.stop();
});

const n = async (sql: string, params: unknown[] = []): Promise<number> => Number((await t.h.sql.query<{ n: string }>(sql, params)).rows[0]?.n ?? 0);
const DAY = 86_400_000;

describe("retention removes whole conversations (FR-024, R12)", () => {
  it("per-execution retention skips turns; a conversation past `retention_execution_days` with no active turn goes whole; a recent one keeps all its turns", async () => {
    await t.h.sql.query("UPDATE nexus.user_settings SET retention_execution_days = 30");
    const agent = await t.agent();
    const old = await createConversation(t.c, agent.id, "script:chat-tool old");
    await waitForIdle(t.c, old.conversation.id);
    const recent = await createConversation(t.c, agent.id, "script:chat-tool recent");
    await waitForIdle(t.c, recent.conversation.id);
    const task = await submit(t.c, agent.id, "an old task");
    for (let i = 0; i < 100 && (await n("SELECT count(*) AS n FROM nexus.executions WHERE id = $1 AND state = 'completed'", [task])) === 0; i++) await new Promise((r) => setTimeout(r, 50));
    // age the old conversation's turns AND the task by 40 days; the conversation's last activity too
    const aged = new Date(Date.now() - 40 * DAY);
    await t.h.sql.query("UPDATE nexus.executions SET ended_at = $2, created_at = $2 WHERE conversation_id = $1 OR id = $3", [old.conversation.id, aged, task]);
    await t.h.sql.query("UPDATE nexus.conversations SET last_activity_at = $2 WHERE id = $1", [old.conversation.id, aged]);
    // a turn of the RECENT conversation is also old (ended long ago) but the conversation had recent activity: per-turn retention must not touch it
    await t.h.sql.query("UPDATE nexus.executions SET ended_at = $2 WHERE conversation_id = $1", [recent.conversation.id, aged]);
    const turnsBefore = await n("SELECT count(*) AS n FROM nexus.executions WHERE conversation_id = $1", [recent.conversation.id]);
    const oldTurns = (await t.h.sql.query<{ id: string }>("SELECT id FROM nexus.executions WHERE conversation_id = $1", [old.conversation.id])).rows.map((r) => r.id);
    expect(oldTurns.length).toBeGreaterThan(0);

    await t.h.app.get(RetentionService).run();

    expect(await n("SELECT count(*) AS n FROM nexus.conversations WHERE id = $1", [old.conversation.id])).toBe(0);
    expect(await n("SELECT count(*) AS n FROM nexus.executions WHERE id = ANY($1)", [oldTurns])).toBe(0);
    expect(await n("SELECT count(*) AS n FROM nexus.conversation_messages WHERE conversation_id = $1", [old.conversation.id])).toBe(0);
    expect(await n("SELECT count(*) AS n FROM nexus.executions WHERE id = $1", [task])).toBe(0); // the old TASK still goes, as before
    expect(await n("SELECT count(*) AS n FROM nexus.conversations WHERE id = $1", [recent.conversation.id])).toBe(1);
    expect(await n("SELECT count(*) AS n FROM nexus.executions WHERE conversation_id = $1", [recent.conversation.id])).toBe(turnsBefore);
    // audited, with the reason
    const audit = await t.h.sql.query<{ details: { reason: string } }>("SELECT details FROM nexus.audit_records WHERE action = 'conversation.deleted' AND target_id = $1", [old.conversation.id]);
    expect(audit.rows[0]?.details.reason).toBe("retention");
    await t.h.sql.query("UPDATE nexus.user_settings SET retention_execution_days = NULL");
  });

  it("a conversation with an active turn is never removed, however old", async () => {
    await t.h.sql.query("UPDATE nexus.user_settings SET retention_execution_days = 1");
    const agent = await t.agent();
    const conv = await createConversation(t.c, agent.id, "script:chat-multistep go");
    await t.h.sql.query("UPDATE nexus.conversations SET last_activity_at = $2 WHERE id = $1", [conv.conversation.id, new Date(Date.now() - 10 * DAY)]);
    await t.h.app.get(RetentionService).run();
    expect(await n("SELECT count(*) AS n FROM nexus.conversations WHERE id = $1", [conv.conversation.id])).toBe(1);
    await waitForIdle(t.c, conv.conversation.id, 30_000);
    await t.h.sql.query("UPDATE nexus.user_settings SET retention_execution_days = NULL");
  });

  it("`pnpm nexus retention:run` removes an expired conversation too (the CLI has no running control plane)", async () => {
    await t.h.sql.query("UPDATE nexus.user_settings SET retention_execution_days = 30");
    const agent = await t.agent();
    const old = await createConversation(t.c, agent.id, "script:chat-tool cli");
    await waitForIdle(t.c, old.conversation.id);
    const aged = new Date(Date.now() - 40 * DAY);
    await t.h.sql.query("UPDATE nexus.executions SET ended_at = $2, created_at = $2 WHERE conversation_id = $1", [old.conversation.id, aged]);
    await t.h.sql.query("UPDATE nexus.conversations SET last_activity_at = $2 WHERE id = $1", [old.conversation.id, aged]);
    const cli = spawnSync("npx", ["tsx", "src/cli.ts", "retention:run"], {
      cwd: join(import.meta.dirname, "..", ".."),
      env: { ...process.env, DATABASE_URL: t.h.postgres.url, REDIS_URL: "redis://127.0.0.1:1", NEXUS_DATA: t.h.dataDir, NEXUS_LOG_LEVEL: "silent" },
      encoding: "utf8",
      timeout: 90_000,
    });
    expect(cli.status, cli.stderr).toBe(0);
    expect(cli.stdout).toMatch(/conversations:\s*1/);
    expect(await n("SELECT count(*) AS n FROM nexus.conversations WHERE id = $1", [old.conversation.id])).toBe(0);
    await t.h.sql.query("UPDATE nexus.user_settings SET retention_execution_days = NULL");
  }, 120_000);
});
