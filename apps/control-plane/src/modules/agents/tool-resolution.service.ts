import { Inject, Injectable } from "@nestjs/common";
import { TOOL_CATALOG, type MemoryMode } from "@nexus/contracts";
import { and, eq, isNull } from "drizzle-orm";
import { DATABASE, type Database, type DbOrTx } from "../../infra/db/client.js";
import { agentToolAssignments, permissionGrants, resources, tools } from "../../infra/db/schema/index.js";

export type ToolRow = typeof tools.$inferSelect;

export interface ResolvedTool {
  readonly tool: ToolRow;
  readonly usable: boolean;
  /** Why it is not usable (shown in "what can this agent access", FR-006). */
  readonly reason: string | null;
}

const PERSISTENT_ONLY = new Set<string>(TOOL_CATALOG.filter((t) => "requiresPersistentMemory" in t && t.requiresPersistentMemory).map((t) => t.key));

/**
 * A tool is offered to the model only if assigned AND (global, or a grant covers its capability on at least one
 * in-scope resource, or an MCP tool grant exists) — data-model `agent_tool_assignments`.
 */
@Injectable()
export class ToolResolutionService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async resolveForAgent(agentId: string, memoryMode: MemoryMode, resourceScope?: readonly string[], db: DbOrTx = this.db): Promise<ResolvedTool[]> {
    const assigned = await db
      .select({ tool: tools })
      .from(agentToolAssignments)
      .innerJoin(tools, eq(tools.id, agentToolAssignments.toolId))
      .where(eq(agentToolAssignments.agentId, agentId))
      .orderBy(tools.key);
    const grants = await db
      .select({ grant: permissionGrants, resource: resources })
      .from(permissionGrants)
      .leftJoin(resources, eq(resources.id, permissionGrants.resourceId))
      .where(and(eq(permissionGrants.agentId, agentId), isNull(permissionGrants.revokedAt)));

    return assigned.map(({ tool }): ResolvedTool => {
      if (!tool.enabled) return { tool, usable: false, reason: "tool is disabled" };
      if (tool.kind === "global") {
        if (PERSISTENT_ONLY.has(tool.key) && memoryMode !== "persistent") return { tool, usable: false, reason: "requires persistent memory" };
        return { tool, usable: true, reason: null };
      }
      if (tool.kind === "mcp") {
        const ok = grants.some((g) => g.grant.targetKind === "tool" && g.grant.toolId === tool.id);
        return ok ? { tool, usable: true, reason: null } : { tool, usable: false, reason: "no permission grant for this integration tool" };
      }
      const capability = tool.capabilityKey;
      const ok = grants.some(
        (g) =>
          g.grant.targetKind === "resource" &&
          g.resource !== null &&
          g.resource.deletedAt === null &&
          g.resource.type === tool.resourceType &&
          (resourceScope === undefined || resourceScope.includes(g.resource.id)) &&
          capability !== null &&
          g.grant.capabilities.includes(capability) &&
          g.resource.capabilities.includes(capability),
      );
      return ok ? { tool, usable: true, reason: null } : { tool, usable: false, reason: `no permission grant for ${capability ?? tool.key}` };
    });
  }
}
