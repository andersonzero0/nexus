import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { startHarness, type Harness } from "../helpers/app-harness.js";

let h: Harness;
let c: Client;

beforeAll(async () => {
  h = await startHarness();
  c = new Client({ connectionString: h.postgres.url });
  await c.connect();
}, 180_000);
afterAll(async () => {
  await c.end();
  await h.stop();
});

describe("audit_records is append-only", () => {
  const id = randomUUID();
  it("accepts INSERT", async () => {
    await c.query(
      `INSERT INTO nexus.audit_records (id, actor_kind, action, target_kind, outcome) VALUES ($1,'platform','test.insert','test','success')`,
      [id],
    );
    const r = await c.query<{ n: number }>("SELECT count(*)::int AS n FROM nexus.audit_records WHERE id=$1", [id]);
    expect(r.rows[0]?.n).toBe(1);
  });
  it("rejects UPDATE", async () => {
    await expect(c.query("UPDATE nexus.audit_records SET action='tampered' WHERE id=$1", [id])).rejects.toThrow(/append-only|permission denied/i);
  });
  it("rejects DELETE", async () => {
    await expect(c.query("DELETE FROM nexus.audit_records WHERE id=$1", [id])).rejects.toThrow(/append-only|permission denied/i);
  });
  it("rejects TRUNCATE", async () => {
    await expect(c.query("TRUNCATE nexus.audit_records")).rejects.toThrow(/append-only|permission denied/i);
  });
  it("rejects UPDATE/DELETE for the owning role too (trigger fires for every role)", async () => {
    const su = new Client({ connectionString: h.postgres.url });
    await su.connect();
    try {
      await su.query("SET ROLE nexus");
      await expect(su.query("DELETE FROM nexus.audit_records")).rejects.toThrow(/append-only|permission denied/i);
    } finally {
      await su.end();
    }
  });
  it("has no foreign keys (records outlive what they reference)", async () => {
    const r = await c.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_constraint WHERE conrelid = 'nexus.audit_records'::regclass AND contype = 'f'`,
    );
    expect(r.rows[0]?.n).toBe(0);
  });
  it("CHECK constraints reject unknown actor kinds and outcomes", async () => {
    await expect(
      c.query(`INSERT INTO nexus.audit_records (id, actor_kind, action, target_kind, outcome) VALUES ($1,'robot','x','t','success')`, [randomUUID()]),
    ).rejects.toThrow();
    await expect(
      c.query(`INSERT INTO nexus.audit_records (id, actor_kind, action, target_kind, outcome) VALUES ($1,'user','x','t','maybe')`, [randomUUID()]),
    ).rejects.toThrow();
  });
});
