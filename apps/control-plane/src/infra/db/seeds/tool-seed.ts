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
         safe_to_retry, produces_visual, enabled)
      VALUES
        (${uuidv7()}, ${t.key}, ${t.key}, ${t.description}, ${t.kind}, ${t.resourceType}, ${t.capability},
         ${JSON.stringify(t.inputSchema)}::jsonb, ${JSON.stringify(t.sensitiveParams)}::jsonb,
         ${t.safeToRetry}, ${t.producesVisual}, true)
      ON CONFLICT (key) DO UPDATE SET
        description = EXCLUDED.description, kind = EXCLUDED.kind, resource_type = EXCLUDED.resource_type,
        capability_key = EXCLUDED.capability_key, input_schema = EXCLUDED.input_schema,
        sensitive_params = EXCLUDED.sensitive_params, safe_to_retry = EXCLUDED.safe_to_retry,
        produces_visual = EXCLUDED.produces_visual
    `);
  }
}
