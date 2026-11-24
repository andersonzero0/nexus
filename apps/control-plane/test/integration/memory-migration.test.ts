import { randomUUID } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startPostgres, type TestPostgres } from "@nexus/testkit";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase } from "../../src/infra/db/client.js";
import { MIGRATIONS_FOLDER } from "../../src/infra/db/migrate.js";
import { runSeeds } from "../../src/infra/db/seeds/index.js";

let postgres: TestPostgres;
let sql: pg.Pool;

const ownerId = randomUUID();
const agentA = randomUUID();
const agentB = randomUUID();
const agentC = randomUUID();
const exTask = randomUUID();
const exTurn = randomUUID();
const conversationId = randomUUID();
const ids = Array.from({ length: 8 }, () => randomUUID());
const [id0 = "", id1 = "", id2 = "", id3 = "", id4 = ""] = ids;

async function migrateTo(folder: string): Promise<void> {
  const { db, pool } = createDatabase(postgres.url, { max: 1 });
  try {
    await migrate(db, { migrationsFolder: folder, migrationsSchema: "nexus", migrationsTable: "__drizzle_migrations" });
  } finally {
    await pool.end();
  }
}

beforeAll(async () => {
  postgres = await startPostgres();
  sql = new pg.Pool({ connectionString: postgres.url, max: 2 });
  // a copy of the migrations before 0010: the database looks like a pre-004 install
  const old = mkdtempSync(join(tmpdir(), "nexus-mig-"));
  cpSync(MIGRATIONS_FOLDER, old, { recursive: true });
  const journalPath = join(old, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: { tag: string }[] };
  // 0010 and every later migration are left out: drizzle orders by date, so a later one applied first would make it skip 0010
  journal.entries = journal.entries.filter((e) => Number(e.tag.slice(0, 4)) < 10);
  writeFileSync(journalPath, JSON.stringify(journal));
  await migrateTo(old);

  const q = (text: string, values: unknown[] = []) => sql.query<Record<string, unknown>>(text, values);
  await q("INSERT INTO nexus.local_users (id, passphrase_hash) VALUES ($1,'x')", [ownerId]);
  for (const [id, name] of [[agentA, "A"], [agentB, "B"], [agentC, "C"]] as const) {
    await q(
      `INSERT INTO nexus.agents (id, owner_id, name, status, model_settings, memory_mode) VALUES ($1,$2,$3,'enabled','{}'::jsonb,'persistent')`,
      [id, ownerId, name],
    );
  }
  await q(`INSERT INTO nexus.conversations (id, owner_id, agent_id, title) VALUES ($1,$2,$3,'t')`, [conversationId, ownerId, agentA]);
  await q(`INSERT INTO nexus.executions (id, owner_id, agent_id, task, state, agent_snapshot, limits, usage, conversation_id, turn_number, turn_kind, lease_mode) VALUES ($1,$2,$3,'t','completed','{}'::jsonb,'{}'::jsonb,'{}'::jsonb,$4,1,'reply','deferred')`, [exTurn, ownerId, agentA, conversationId]);
  await q(`INSERT INTO nexus.executions (id, owner_id, agent_id, task, state, agent_snapshot, limits, usage) VALUES ($1,$2,$3,'t','completed','{}'::jsonb,'{}'::jsonb,'{}'::jsonb)`, [exTask, ownerId, agentA]);

  const t = (n: number) => new Date(Date.UTC(2026, 0, n));
  const insert = (id: string, agent: string, content: string, created: Date, source: string | null) =>
    q("INSERT INTO nexus.agent_memory_items (id, agent_id, content, source_execution_id, created_at) VALUES ($1,$2,$3,$4,$5)", [id, agent, content, source, created]);
  await insert(id0, agentA, "Use PDF for reports", t(1), exTask);
  await insert(id1, agentA, "  use  pdf for REPORTS\n", t(2), exTurn); // duplicate of the first (normalized)
  await insert(id2, agentA, "Owner prefers short answers", t(3), exTurn);
  await insert(id3, agentA, "Another note", t(4), null);
  await insert(id4, agentB, "B only note", t(1), null);
  // agent C has memory.save assigned (the pre-004 tool row is created by hand: seeds run after the migration)
  await q(`INSERT INTO nexus.tools (id, key, name, description, kind, input_schema) VALUES (gen_random_uuid(),'memory.save','memory.save','d','global','{}'::jsonb)`);
  await q(`INSERT INTO nexus.agent_tool_assignments (agent_id, tool_id) SELECT $1, id FROM nexus.tools WHERE key = 'memory.save'`, [agentC]);

  await migrateTo(MIGRATIONS_FOLDER);
  const { db, pool } = createDatabase(postgres.url, { max: 1 });
  try {
    await runSeeds(db);
  } finally {
    await pool.end();
  }
}, 240_000);

afterAll(async () => {
  await sql.end();
  await postgres.stop();
});

describe("migration 0010 on pre-004 data", () => {
  it("existing items become active facts with refs 1..n per agent by created_at, id", async () => {
    const rows = (await sql.query<Record<string, unknown>>("SELECT id, type, status, ref_no, content_norm_sha256, last_confirmed_at, updated_at, created_at FROM nexus.agent_memory_items WHERE agent_id = $1 ORDER BY ref_no", [agentA])).rows;
    expect(rows.map((r) => r["id"])).toEqual([ids[0], ids[2], ids[3]]); // the later duplicate is gone
    expect(rows.map((r) => r["ref_no"])).toEqual([1, 2, 3]);
    for (const r of rows) {
      expect(r["type"]).toBe("fact");
      expect(r["status"]).toBe("active");
      expect(r["content_norm_sha256"]).toMatch(/^[0-9a-f]{64}$/);
      expect(r["last_confirmed_at"]).toEqual(r["created_at"]);
      expect(r["updated_at"]).toEqual(r["created_at"]);
    }
    const b = (await sql.query<Record<string, unknown>>("SELECT ref_no FROM nexus.agent_memory_items WHERE agent_id = $1", [agentB])).rows;
    expect(b.map((r) => r["ref_no"])).toEqual([1]);
  });

  it("agents.memory_ref_seq = the highest ref per agent", async () => {
    const r = (await sql.query<Record<string, unknown>>("SELECT id, memory_ref_seq FROM nexus.agents WHERE owner_id = $1", [ownerId])).rows;
    const seq = Object.fromEntries(r.map((x) => [String(x["id"]), x["memory_ref_seq"]]));
    expect(seq[agentA]).toBe(3);
    expect(seq[agentB]).toBe(1);
    expect(seq[agentC]).toBe(0);
  });

  it("origin is conversation / execution / unknown by the source execution", async () => {
    const o = (await sql.query<Record<string, unknown>>("SELECT id, origin_kind, origin_conversation_id FROM nexus.agent_memory_items WHERE agent_id = $1", [agentA])).rows;
    const by = Object.fromEntries(o.map((x) => [String(x["id"]), x]));
    expect(by[id0]?.["origin_kind"]).toBe("execution");
    expect(by[id2]?.["origin_kind"]).toBe("conversation");
    expect(by[id2]?.["origin_conversation_id"]).toBe(conversationId);
    expect(by[id3]?.["origin_kind"]).toBe("unknown");
  });

  it("the normalized duplicate is removed and audited without its text", async () => {
    const a = (await sql.query<Record<string, unknown>>("SELECT details FROM nexus.audit_records WHERE action = 'memory.item_removed'")).rows;
    expect(a).toHaveLength(1);
    expect(a[0]?.["details"]).toEqual({ itemId: ids[1], reason: "duplicate_at_migration" });
    expect(JSON.stringify(a)).not.toMatch(/pdf/i);
  });

  it("the new unique indexes and checks hold", async () => {
    await expect(sql.query<Record<string, unknown>>("INSERT INTO nexus.agent_memory_items (id, agent_id, content, ref_no, content_norm_sha256) VALUES ($1,$2,'x',1,'h1')", [randomUUID(), agentA])).rejects.toThrow(/agent_memory_items_agent_ref_uq/);
    await expect(sql.query<Record<string, unknown>>("INSERT INTO nexus.agent_memory_items (id, agent_id, content, ref_no, content_norm_sha256, status) VALUES ($1,$2,'x',9,'h9','pending')", [randomUUID(), agentA])).rejects.toThrow(/pending_reason/);
  });

  it("agents with memory.save get memory.update and memory.remove once the rows exist (idempotent)", async () => {
    await sql.query<Record<string, unknown>>(
      `INSERT INTO nexus.tools (id, key, name, description, kind, input_schema) VALUES (gen_random_uuid(),'memory.update','memory.update','d','global','{}'::jsonb), (gen_random_uuid(),'memory.remove','memory.remove','d','global','{}'::jsonb) ON CONFLICT (key) DO NOTHING`,
    );
    const { db, pool } = createDatabase(postgres.url, { max: 1 });
    try {
      await runSeeds(db);
      await runSeeds(db);
    } finally {
      await pool.end();
    }
    const r = (await sql.query<Record<string, unknown>>(
      `SELECT t.key FROM nexus.agent_tool_assignments a JOIN nexus.tools t ON t.id = a.tool_id WHERE a.agent_id = $1 AND t.key LIKE 'memory.%' ORDER BY t.key`,
      [agentC],
    )).rows.map((x) => x["key"]);
    expect(r).toEqual(["memory.remove", "memory.save", "memory.update"]);
  });
});
