import { BASE_PROMPT_VERSIONS, basePromptSha256 } from "@nexus/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase } from "../../src/infra/db/client.js";
import { runSeeds } from "../../src/infra/db/seeds/index.js";
import { startHarness, type Harness } from "../helpers/app-harness.js";

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h.stop();
});

describe("base prompt seed", () => {
  it("seeds v1 from the code registry and is idempotent on a second boot", async () => {
    const v1 = (BASE_PROMPT_VERSIONS[0] as (typeof BASE_PROMPT_VERSIONS)[number]);
    const rows = (await h.sql.query<Record<string, unknown>>("SELECT version, core_text, memory_rules_text, sha256, published_at FROM nexus.base_prompt_versions ORDER BY version")).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ version: 1, core_text: v1.core, memory_rules_text: v1.memoryRules, sha256: basePromptSha256(v1) });
    const { db, pool } = createDatabase(h.postgres.url, { max: 1 });
    try {
      await runSeeds(db);
      await runSeeds(db);
    } finally {
      await pool.end();
    }
    expect((await h.sql.query<Record<string, unknown>>("SELECT count(*)::int AS n FROM nexus.base_prompt_versions")).rows[0]?.n).toBe(1);
  });

  it("is immutable: UPDATE and DELETE raise", async () => {
    await expect(h.sql.query<Record<string, unknown>>("UPDATE nexus.base_prompt_versions SET core_text = 'x' WHERE version = 1")).rejects.toThrow(/immutable/i);
    await expect(h.sql.query<Record<string, unknown>>("DELETE FROM nexus.base_prompt_versions WHERE version = 1")).rejects.toThrow(/immutable/i);
  });

  it("a stored row whose digest differs from the code stops the boot with a clear error", async () => {
    // the trigger blocks UPDATE, so simulate a divergent row with a replica of the registry at a version the code also has
    await h.sql.query<Record<string, unknown>>("ALTER TABLE nexus.base_prompt_versions DISABLE TRIGGER base_prompt_versions_immutable");
    try {
      await h.sql.query<Record<string, unknown>>("UPDATE nexus.base_prompt_versions SET sha256 = 'deadbeef' WHERE version = 1");
      const { db, pool } = createDatabase(h.postgres.url, { max: 1 });
      try {
        await expect(runSeeds(db)).rejects.toThrow(/base prompt version 1 .* differs from the code/);
      } finally {
        await pool.end();
      }
      await h.sql.query<Record<string, unknown>>("UPDATE nexus.base_prompt_versions SET sha256 = $1 WHERE version = 1", [basePromptSha256((BASE_PROMPT_VERSIONS[0] as (typeof BASE_PROMPT_VERSIONS)[number]))]);
    } finally {
      await h.sql.query<Record<string, unknown>>("ALTER TABLE nexus.base_prompt_versions ENABLE TRIGGER base_prompt_versions_immutable");
    }
  });
});
