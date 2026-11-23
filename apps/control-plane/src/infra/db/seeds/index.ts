import { sql } from "drizzle-orm";
import type { Database } from "../client.js";
import { seedBasePromptVersions } from "./base-prompt-seed.js";
import { seedEnvironmentTemplates } from "./template-seed.js";
import { seedToolCatalog } from "./tool-seed.js";

async function tableExists(db: Database, name: string): Promise<boolean> {
  const res = await db.execute<{ present: boolean }>(sql`SELECT to_regclass(${`nexus.${name}`}) IS NOT NULL AS present`);
  return res.rows[0]?.present === true;
}

/**
 * Idempotent catalog seeding, run by `pnpm db:migrate` (T056). Each seed targets a table that a later phase
 * creates (tools: US1, approval_policies: M2). The bundled price list is static data (./price-list.ts) applied by the
 * model-catalog service when it creates catalog entries; a seed whose table does not exist yet is skipped so this
 * runner works at every milestone.
 */
export async function runSeeds(db: Database): Promise<{ applied: string[]; skipped: string[] }> {
  const applied: string[] = [];
  const skipped: string[] = [];
  const steps: Array<{ name: string; table: string; run: () => Promise<void> }> = [
    { name: "base_prompt_versions", table: "base_prompt_versions", run: () => seedBasePromptVersions(db) },
    { name: "tools", table: "tools", run: () => seedToolCatalog(db) },
    { name: "environment_templates", table: "environment_templates", run: () => seedEnvironmentTemplates(db) },
  ];
  for (const s of steps) {
    if (await tableExists(db, s.table)) {
      await s.run();
      applied.push(s.name);
    } else {
      skipped.push(s.name);
    }
  }
  return { applied, skipped };
}
