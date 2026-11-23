import type { SqlExecutor } from "@nexus/testkit";

/** Inserts a base prompt version row the way a platform release would (test helper: the code registry is not edited). */
export async function publishBaseVersion(
  db: SqlExecutor,
  v: { version: number; core: string; memoryRules: string },
): Promise<void> {
  const { createHash } = await import("node:crypto");
  const sha = createHash("sha256").update(v.core + "\n\n" + v.memoryRules).digest("hex");
  await db.query(
    "INSERT INTO nexus.base_prompt_versions (version, core_text, memory_rules_text, sha256, published_at) VALUES ($1,$2,$3,$4,now())",
    [v.version, v.core, v.memoryRules, sha],
  );
}

/** Puts a started execution back in the state a runner takes over: `running` with no live lease (a `continue` claim). */
export async function makeContinuable(db: SqlExecutor, executionId: string): Promise<void> {
  await db.query("UPDATE nexus.executions SET state = 'running', runner_lease_expires_at = now() - interval '1 second' WHERE id = $1", [executionId]);
}

export async function runPromptRow(db: SqlExecutor, executionId: string): Promise<Record<string, unknown> | undefined> {
  return (await db.query("SELECT * FROM nexus.run_prompts WHERE execution_id = $1", [executionId])).rows[0];
}

export interface FakeIntegration {
  readonly id: string;
  readonly resourceId: string;
  readonly toolKeys: string[];
  readonly toolIds: string[];
}

/**
 * An integration with named tools that exists only in the database (no MCP server behind it): enough to exercise tool selection, found
 * tools and the offered check. A call to one of its tools reaches the MCP adapter and fails as unreachable, which is not a refusal.
 */
export async function seedFakeIntegration(db: SqlExecutor, ownerId: string, name: string, toolNames: readonly string[], descriptions: Record<string, string> = {}): Promise<FakeIntegration> {
  const { randomUUID } = await import("node:crypto");
  const id = randomUUID();
  const resourceId = randomUUID();
  await db.query("INSERT INTO nexus.integrations (id, owner_id, name, kind, url, status) VALUES ($1,$2,$3,'mcp_streamable_http','http://127.0.0.1:1/mcp','connected')", [id, ownerId, name]);
  await db.query(`INSERT INTO nexus.resources (id, owner_id, type, origin_kind, origin_id, name, status, exclusive, capabilities, config) VALUES ($1,$2,'mcp_server','integration',$3,$4,'available',false,'["mcp.invoke"]'::jsonb,'{}'::jsonb)`, [resourceId, ownerId, id, name]);
  const toolKeys: string[] = [];
  const toolIds: string[] = [];
  for (const n of toolNames) {
    const toolId = randomUUID();
    const key = `mcp.${id}.${n}`;
    await db.query(
      `INSERT INTO nexus.tools (id, key, name, description, kind, resource_type, capability_key, integration_id, input_schema, sensitive_params, safe_to_retry, produces_visual, enabled) VALUES ($1,$2,$3,$4,'mcp','mcp_server','mcp.invoke',$5,'{"type":"object","properties":{},"additionalProperties":true}'::jsonb,'[]'::jsonb,false,false,true)`,
      [toolId, key, n, descriptions[n] ?? `Does ${n.replaceAll("_", " ")} on ${name}`, id],
    );
    toolKeys.push(key);
    toolIds.push(toolId);
  }
  return { id, resourceId, toolKeys, toolIds };
}

/** Assigns tools to an agent and grants them (a tool grant per tool), the way the owner would for an integration. */
export async function giveAgentTools(db: SqlExecutor, ownerId: string, agentId: string, toolIds: readonly string[], withGrant = true): Promise<void> {
  const { randomUUID } = await import("node:crypto");
  for (const toolId of toolIds) {
    await db.query("INSERT INTO nexus.agent_tool_assignments (agent_id, tool_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", [agentId, toolId]);
    if (withGrant) await db.query(`INSERT INTO nexus.permission_grants (id, owner_id, agent_id, target_kind, tool_id, capabilities, restrictions) VALUES ($1,$2,$3,'tool',$4,'["mcp.invoke"]'::jsonb,'{}'::jsonb)`, [randomUUID(), ownerId, agentId, toolId]);
  }
}
