import { TOOL_CATALOG } from "@nexus/contracts";
import { uuidv7 } from "@nexus/domain";
import { sql } from "drizzle-orm";
import type { Database } from "../client.js";

/**
 * Upserts the built-in tool catalog (contracts/resource-adapters.md). Keyed on the unique `tools.key`, so it is
 * idempotent and preserves row ids. Requires the `tools` table (created by the agents schema in US1).
 */
export async function seedToolCatalog(db: Database): Promise<void> {
  for (const t of TOOL_CATALOG) {
    await db.execute(sql`
      INSERT INTO nexus.tools
        (id, key, name, description, kind, resource_type, capability_key, input_schema, sensitive_params,
         safe_to_retry, produces_visual, enabled, platform_aid)
      VALUES
        (${uuidv7()}, ${t.key}, ${t.key}, ${t.description}, ${t.kind}, ${t.resourceType}, ${t.capability},
         ${JSON.stringify(t.inputSchema)}::jsonb, ${JSON.stringify(t.sensitiveParams)}::jsonb,
         ${t.safeToRetry}, ${t.producesVisual}, true, ${"platformAid" in t && t.platformAid})
      ON CONFLICT (key) DO UPDATE SET
        description = EXCLUDED.description, kind = EXCLUDED.kind, resource_type = EXCLUDED.resource_type,
        capability_key = EXCLUDED.capability_key, input_schema = EXCLUDED.input_schema,
        sensitive_params = EXCLUDED.sensitive_params, safe_to_retry = EXCLUDED.safe_to_retry,
        produces_visual = EXCLUDED.produces_visual, platform_aid = EXCLUDED.platform_aid
    `);
  }
  // Spec 004: agents that already have `memory.save` get `memory.update` and `memory.remove` (idempotent; a no-op until those rows exist).
  await db.execute(sql`
    INSERT INTO nexus.agent_tool_assignments (agent_id, tool_id)
    SELECT a.agent_id, t.id
    FROM nexus.agent_tool_assignments a
    JOIN nexus.tools save ON save.id = a.tool_id AND save.key = 'memory.save'
    JOIN nexus.tools t ON t.key IN ('memory.update', 'memory.remove')
    ON CONFLICT DO NOTHING
  `);
}
