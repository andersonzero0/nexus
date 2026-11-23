import { Inject, Injectable } from "@nestjs/common";
import {
  type Agent,
  type AgentAccess,
  type AgentCreateParsed,
  type AgentDisable,
  type AgentPatch,
  type AgentStatus,
  type AgentSummary,
  ModelSettingsSchema,
  getCapability,
} from "@nexus/contracts";
import { uuidv7 } from "@nexus/domain";
import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { NexusError, notFound } from "../../common/errors.js";
import { isUniqueViolation } from "../../common/pg-errors.js";
import { DATABASE, type Database, type DbOrTx } from "../../infra/db/client.js";
import { agents, agentToolAssignments, executions, permissionGrants, providerCredentials, resources, tools } from "../../infra/db/schema/index.js";
import { AuditService } from "../audit/audit.service.js";
import { CancelService } from "../executions/cancel.service.js";
import { EventWriterService, type TxContext } from "../executions/event-writer.service.js";
import { AgentStatusService } from "./agent-status.service.js";
import { ToolResolutionService } from "./tool-resolution.service.js";

type Row = typeof agents.$inferSelect;

/**
 * Spec 003: what other modules do inside the soft-delete transaction of an agent (the conversations module discards the agent's
 * pending messages and closes its conversations). A registry instead of an import: agents never import conversations
 * (dependency-cruiser `agents-executions-no-conversations`).
 */
export type AgentDeletedHandler = (ctx: TxContext, agentId: string, options: { readonly deleteHistory: boolean }) => Promise<void>;

const ACTIVE_STATES = ["queued", "initializing", "running", "waiting_for_approval", "paused"] as const;

const nameTaken = (): NexusError =>
  new NexusError("VALIDATION_FAILED", "An agent with this name already exists", { status: 409, issues: [{ path: ["name"], message: "already in use" }] });

@Injectable()
export class AgentsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(AgentStatusService) private readonly status: AgentStatusService,
    @Inject(ToolResolutionService) private readonly toolResolution: ToolResolutionService,
    @Inject(CancelService) private readonly cancel: CancelService,
    @Inject(EventWriterService) private readonly events: EventWriterService,
  ) {}

  private readonly deletedHandlers: AgentDeletedHandler[] = [];

  /** Runs `handler` in the transaction that soft-deletes an agent, after the agent row itself is updated. */
  onAgentDeleted(handler: AgentDeletedHandler): void {
    this.deletedHandlers.push(handler);
  }

  private async toolKeysOf(agentId: string, db: DbOrTx = this.db): Promise<string[]> {
    const rows = await db
      .select({ key: tools.key })
      .from(agentToolAssignments)
      .innerJoin(tools, eq(tools.id, agentToolAssignments.toolId))
      .where(eq(agentToolAssignments.agentId, agentId))
      .orderBy(tools.key);
    return rows.map((r) => r.key);
  }

  private toDto(r: Row, toolKeys: string[]): Agent {
    return {
      id: r.id,
      name: r.name,
      description: r.description,
      instructions: r.instructions,
      enabled: r.enabled,
      status: r.status as AgentStatus,
      statusReasons: r.statusReasons,
      providerCredentialId: r.providerCredentialId,
      modelId: r.modelId,
      modelSettings: ModelSettingsSchema.parse(r.modelSettings),
      memoryMode: r.memoryMode as Agent["memoryMode"],
      limits: { maxSteps: r.limitMaxSteps, maxDurationS: r.limitMaxDurationS, maxSpendUsd: r.limitMaxSpendUsd === null ? null : Number(r.limitMaxSpendUsd) },
      toolKeys,
      version: r.version,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  private async liveRow(ownerId: string, id: string, db: DbOrTx = this.db): Promise<Row> {
    const row = (await db.select().from(agents).where(and(eq(agents.id, id), eq(agents.ownerId, ownerId), isNull(agents.deletedAt))).limit(1))[0];
    if (!row) throw notFound("Agent");
    return row;
  }

  private async resolveToolIds(keys: readonly string[], db: DbOrTx): Promise<Array<{ id: string; key: string }>> {
    const unique = [...new Set(keys)];
    if (unique.length === 0) return [];
    const found = await db.select({ id: tools.id, key: tools.key, enabled: tools.enabled }).from(tools).where(and(inArray(tools.key, unique), eq(tools.platformAid, false)));
    const bad = unique.filter((k) => !found.some((f) => f.key === k && f.enabled));
    if (bad.length > 0) throw new NexusError("VALIDATION_FAILED", `Unknown or disabled tools: ${bad.join(", ")}`, { issues: [{ path: ["toolKeys"], message: `unknown or disabled: ${bad.join(", ")}` }] });
    return found;
  }

  private async assertCredentialOwned(ownerId: string, credentialId: string | null, db: DbOrTx): Promise<void> {
    if (credentialId === null) return;
    const ok = (await db.select({ id: providerCredentials.id }).from(providerCredentials).where(and(eq(providerCredentials.id, credentialId), eq(providerCredentials.ownerId, ownerId))).limit(1))[0];
    if (!ok) throw new NexusError("VALIDATION_FAILED", "Provider credential not found", { issues: [{ path: ["providerCredentialId"], message: "not found" }] });
  }

  async create(ownerId: string, input: AgentCreateParsed): Promise<Agent> {
    const id = uuidv7();
    try {
      return await this.db.transaction(async (tx) => {
        await this.assertCredentialOwned(ownerId, input.providerCredentialId, tx);
        const toolRows = await this.resolveToolIds(input.toolKeys, tx);
        const derived = await this.status.evaluate({ enabled: true, providerCredentialId: input.providerCredentialId, modelId: input.modelId }, tx);
        const [row] = await tx
          .insert(agents)
          .values({
            id,
            ownerId,
            name: input.name,
            description: input.description,
            instructions: input.instructions,
            enabled: true,
            status: derived.status,
            statusReasons: derived.reasons,
            providerCredentialId: input.providerCredentialId,
            modelId: input.modelId,
            modelSettings: input.modelSettings,
            memoryMode: input.memoryMode,
            limitMaxSteps: input.limits.maxSteps,
            limitMaxDurationS: input.limits.maxDurationS,
            limitMaxSpendUsd: input.limits.maxSpendUsd === null ? null : String(input.limits.maxSpendUsd),
          })
          .returning();
        if (toolRows.length > 0) await tx.insert(agentToolAssignments).values(toolRows.map((t) => ({ agentId: id, toolId: t.id })));
        await this.audit.record({ actorKind: "user", actorId: ownerId, action: "agent.created", targetKind: "agent", targetId: id, outcome: "success", details: { name: input.name, toolKeys: input.toolKeys } }, tx);
        return this.toDto(row as Row, [...new Set(input.toolKeys)].sort());
      });
    } catch (e) {
      if (isUniqueViolation(e, "agents_owner_name_live_uq")) throw nameTaken();
      throw e;
    }
  }

  async list(ownerId: string, status?: AgentStatus): Promise<AgentSummary[]> {
    const rows = await this.db
      .select({ agent: agents, providerLabel: providerCredentials.label })
      .from(agents)
      .leftJoin(providerCredentials, eq(providerCredentials.id, agents.providerCredentialId))
      .where(and(eq(agents.ownerId, ownerId), isNull(agents.deletedAt), status ? eq(agents.status, status) : undefined))
      .orderBy(desc(agents.updatedAt));
    return rows.map(({ agent: a, providerLabel }) => ({
      id: a.id,
      name: a.name,
      description: a.description,
      enabled: a.enabled,
      status: a.status as AgentStatus,
      statusReasons: a.statusReasons,
      modelId: a.modelId,
      memoryMode: a.memoryMode as Agent["memoryMode"],
      updatedAt: a.updatedAt.toISOString(),
      providerLabel,
    }));
  }

  async get(ownerId: string, id: string): Promise<Agent> {
    const row = await this.liveRow(ownerId, id);
    return this.toDto(row, await this.toolKeysOf(id));
  }

  async patch(ownerId: string, id: string, patch: AgentPatch): Promise<Agent> {
    try {
      return await this.db.transaction(async (tx) => {
        const current = await this.liveRow(ownerId, id, tx);
        if (current.version !== patch.ifVersion) {
          throw new NexusError("VERSION_CONFLICT", "The agent was changed by someone else; reload and retry", { context: { currentVersion: current.version } });
        }
        const credentialId = patch.providerCredentialId !== undefined ? patch.providerCredentialId : current.providerCredentialId;
        const modelId = patch.modelId !== undefined ? patch.modelId : current.modelId;
        await this.assertCredentialOwned(ownerId, credentialId, tx);
        const derived = await this.status.evaluate({ enabled: current.enabled, providerCredentialId: credentialId, modelId }, tx);
        const set: Partial<typeof agents.$inferInsert> = {
          providerCredentialId: credentialId,
          modelId,
          status: derived.status,
          statusReasons: derived.reasons,
          version: current.version + 1,
          updatedAt: new Date(),
        };
        if (patch.name !== undefined) set.name = patch.name;
        if (patch.description !== undefined) set.description = patch.description;
        if (patch.instructions !== undefined) set.instructions = patch.instructions;
        if (patch.modelSettings !== undefined) set.modelSettings = patch.modelSettings;
        if (patch.memoryMode !== undefined) set.memoryMode = patch.memoryMode;
        if (patch.limits !== undefined) {
          set.limitMaxSteps = patch.limits.maxSteps;
          set.limitMaxDurationS = patch.limits.maxDurationS;
          set.limitMaxSpendUsd = patch.limits.maxSpendUsd === null ? null : String(patch.limits.maxSpendUsd);
        }
        // optimistic lock enforced in SQL too, so two concurrent patches cannot both win
        const updated = await tx.update(agents).set(set).where(and(eq(agents.id, id), eq(agents.version, patch.ifVersion))).returning();
        const row = updated[0];
        if (!row) throw new NexusError("VERSION_CONFLICT", "The agent was changed by someone else; reload and retry");
        if (patch.toolKeys !== undefined) {
          const toolRows = await this.resolveToolIds(patch.toolKeys, tx);
          await tx.delete(agentToolAssignments).where(eq(agentToolAssignments.agentId, id));
          if (toolRows.length > 0) await tx.insert(agentToolAssignments).values(toolRows.map((t) => ({ agentId: id, toolId: t.id })));
        }
        await this.audit.record({ actorKind: "user", actorId: ownerId, action: "agent.updated", targetKind: "agent", targetId: id, outcome: "success", details: { changed: Object.keys(patch).filter((k) => k !== "ifVersion") } }, tx);
        return this.toDto(row, await this.toolKeysOf(id, tx));
      });
    } catch (e) {
      if (isUniqueViolation(e, "agents_owner_name_live_uq")) throw nameTaken();
      throw e;
    }
  }

  async enable(ownerId: string, id: string): Promise<Agent> {
    return this.db.transaction(async (tx) => {
      const current = await this.liveRow(ownerId, id, tx);
      const derived = await this.status.evaluate({ enabled: true, providerCredentialId: current.providerCredentialId, modelId: current.modelId }, tx);
      const [row] = await tx.update(agents).set({ enabled: true, status: derived.status, statusReasons: derived.reasons, version: current.version + 1, updatedAt: new Date() }).where(eq(agents.id, id)).returning();
      await this.audit.record({ actorKind: "user", actorId: ownerId, action: "agent.enabled", targetKind: "agent", targetId: id, outcome: "success" }, tx);
      return this.toDto(row as Row, await this.toolKeysOf(id, tx));
    });
  }

  async disable(ownerId: string, id: string, body: AgentDisable): Promise<Agent> {
    const agent = await this.db.transaction(async (tx) => {
      const current = await this.liveRow(ownerId, id, tx);
      const [row] = await tx.update(agents).set({ enabled: false, status: "disabled", statusReasons: [], version: current.version + 1, updatedAt: new Date() }).where(eq(agents.id, id)).returning();
      await this.audit.record({ actorKind: "user", actorId: ownerId, action: "agent.disabled", targetKind: "agent", targetId: id, outcome: "success", details: { runningExecutions: body.runningExecutions } }, tx);
      return this.toDto(row as Row, await this.toolKeysOf(id, tx));
    });
    if (body.runningExecutions === "cancel") await this.cancel.cancelActiveForAgent(ownerId, id);
    return agent;
  }

  /** Agents whose deletion is in progress: their conversations must not start new turns from waiting messages (those are discarded). */
  private readonly deleting = new Set<string>();
  isDeleting(agentId: string): boolean {
    return this.deleting.has(agentId);
  }

  async delete(ownerId: string, id: string, deleteHistory: boolean): Promise<void> {
    this.deleting.add(id);
    try {
      await this.doDelete(ownerId, id, deleteHistory);
    } finally {
      this.deleting.delete(id);
    }
  }

  private async doDelete(ownerId: string, id: string, deleteHistory: boolean): Promise<void> {
    // Spec 003: deleting an agent stops its conversation turns (a conversation is not "work in progress" the owner must cancel by hand);
    // tasks keep today's rule: cancel them first.
    const turns = await this.db
      .select({ id: executions.id })
      .from(executions)
      .where(and(eq(executions.agentId, id), eq(executions.ownerId, ownerId), isNotNull(executions.conversationId), inArray(executions.state, [...ACTIVE_STATES])));
    for (const t of turns) await this.cancel.cancel(ownerId, t.id);

    await this.events.run(async (ctx) => {
      const tx = ctx.tx;
      const current = await this.liveRow(ownerId, id, tx);
      const active = await tx
        .select({ id: executions.id })
        .from(executions)
        // a turn whose stop is still in flight does not block the deletion, unless its rows are about to be deleted too
        .where(and(eq(executions.agentId, id), inArray(executions.state, [...ACTIVE_STATES]), deleteHistory ? undefined : isNull(executions.conversationId)));
      if (active.length > 0) {
        throw new NexusError("AGENT_HAS_ACTIVE_EXECUTIONS", "The agent has executions that are not finished", { context: { executionIds: active.map((e) => e.id) } });
      }
      if (deleteHistory) await tx.delete(executions).where(eq(executions.agentId, id));
      // Soft delete: history keeps the agent snapshot and the row (so the FK from executions stays valid).
      await tx.update(agents).set({ deletedAt: new Date(), enabled: false, status: "disabled", statusReasons: [], updatedAt: new Date() }).where(eq(agents.id, id));
      await tx.delete(permissionGrants).where(and(eq(permissionGrants.agentId, id), isNull(permissionGrants.revokedAt)));
      await this.audit.record({ actorKind: "user", actorId: ownerId, action: "agent.deleted", targetKind: "agent", targetId: id, outcome: "success", details: { name: current.name, deleteHistory } }, tx);
      for (const handler of this.deletedHandlers) await handler(ctx, id, { deleteHistory });
    });
  }

  /** FR-006: tools (usable or not, and why) and the resources/capabilities the agent was granted. */
  async access(ownerId: string, id: string): Promise<AgentAccess> {
    const agent = await this.liveRow(ownerId, id);
    const resolved = await this.toolResolution.resolveForAgent(id, agent.memoryMode as Agent["memoryMode"]);
    const grantRows = await this.db
      .select({ grant: permissionGrants, resource: resources })
      .from(permissionGrants)
      .innerJoin(resources, eq(resources.id, permissionGrants.resourceId))
      .where(and(eq(permissionGrants.agentId, id), isNull(permissionGrants.revokedAt), isNull(resources.deletedAt)));
    const warnings: string[] = [];
    for (const r of resolved) if (!r.usable && r.tool.kind !== "global") warnings.push(`${r.tool.key}: ${r.reason ?? "not usable"}`);
    if (agent.status === "misconfigured") for (const reason of agent.statusReasons) warnings.push(`agent: ${reason}`);
    for (const { grant, resource } of grantRows) {
      if (resource.status !== "available") warnings.push(`${resource.name}: ${resource.status}; calls on it are held until it is available again`);
      for (const c of grant.capabilities) if (!resource.capabilities.includes(c)) warnings.push(`${resource.name}: granted ${c}, but the resource no longer exposes it`);
      // a grant lets a tool act; without a usable tool of this kind the agent is "connected" yet cannot use the resource at all
      const covered = resolved.some((r) => r.usable && r.tool.resourceType === resource.type && r.tool.capabilityKey !== null && grant.capabilities.includes(r.tool.capabilityKey));
      if (!covered) warnings.push(`${resource.name}: the agent has no ${resource.type} tool it can use here, so it cannot act on it. Add one in the agent's settings`);
    }
    return {
      tools: resolved.map((r) => ({ key: r.tool.key, kind: r.tool.kind as "global" | "resource" | "mcp", usable: r.usable, reason: r.reason })),
      resources: grantRows.map(({ grant, resource }) => ({
        resource: { id: resource.id, name: resource.name, type: resource.type as never, status: resource.status },
        grant: { id: grant.id, restrictions: Object.keys(grant.restrictions).length > 0 ? grant.restrictions : null },
        capabilities: grant.capabilities.filter((c) => getCapability(c) !== undefined),
        toolsUsable: resolved.filter((r) => r.usable && r.tool.resourceType === resource.type && r.tool.capabilityKey !== null && grant.capabilities.includes(r.tool.capabilityKey)).map((r) => r.tool.key),
      })),
      warnings,
    };
  }

  /** Count of non-terminal executions (used by tests and the delete guard). */
  async activeExecutionCount(agentId: string): Promise<number> {
    const [r] = await this.db.select({ n: sql<number>`count(*)::int` }).from(executions).where(and(eq(executions.agentId, agentId), inArray(executions.state, [...ACTIVE_STATES])));
    return r?.n ?? 0;
  }
}
