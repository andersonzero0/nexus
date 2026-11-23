import { BASE_PROMPT_VERSIONS, basePromptSha256 } from "@nexus/domain";
import { sql } from "drizzle-orm";
import type { Database } from "../client.js";

/**
 * Seeds `base_prompt_versions` from the code registry (spec 004, FR-014). Idempotent: missing versions are inserted; a stored
 * row whose digest differs from the code stops the boot, because a published base text is never edited (a change is a new version).
 */
export async function seedBasePromptVersions(db: Database): Promise<void> {
  for (const v of BASE_PROMPT_VERSIONS) {
    const sha = basePromptSha256(v);
    await db.execute(sql`
      INSERT INTO nexus.base_prompt_versions (version, core_text, memory_rules_text, sha256, published_at)
      VALUES (${v.version}, ${v.core}, ${v.memoryRules}, ${sha}, ${v.publishedAt}::timestamptz)
      ON CONFLICT (version) DO NOTHING
    `);
    const stored = (await db.execute<{ sha256: string }>(sql`SELECT sha256 FROM nexus.base_prompt_versions WHERE version = ${v.version}`)).rows[0];
    if (stored?.sha256 !== sha) {
      throw new Error(`base prompt version ${String(v.version)} in the database differs from the code (a published base text is immutable; publish a new version instead)`);
    }
  }
}
