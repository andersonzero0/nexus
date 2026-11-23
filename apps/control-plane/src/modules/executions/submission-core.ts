import { createHash } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import type { Agent, ProviderStatus, ResourceType, TranscriptEntry } from "@nexus/contracts";
import { promptSettingsDigest, uuidv7, validateSubmission } from "@nexus/domain";
import { and, eq, isNull } from "drizzle-orm";
import { NexusError, notFound } from "../../common/errors.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import {
  agentToolAssignments,
  agentPromptSettings,
  agents,
  executions,
  modelCatalogEntries,
  permissionGrants,
  providerCredentials,
  resources,
  tools,
  transcriptEntries,
} from "../../infra/db/schema/index.js";
import { RedactionService } from "../../infra/redaction/redaction.module.js";
import { AuditService } from "../audit/audit.service.js";
import { LeaseSchedulerService } from "../leases/lease-scheduler.service.js";
import type { TxContext } from "./event-writer.service.js";
import { EventWriterService } from "./event-writer.service.js";
import { emptyUsage } from "./execution-mapper.js";
import { LifecycleService } from "./lifecycle.service.js";

type AgentRow = typeof agents.$inferSelect;
type ModelRow = typeof modelCatalogEntries.$inferSelect;
type CredentialRow = typeof providerCredentials.$inferSelect;
type ToolRow = typeof tools.$inferSelect;

/** An agent that passed `validateSubmission` plus everything needed to snapshot it. Read from committed state; the insert re-uses it. */
export interface ValidatedSubmission {
  readonly ownerId: string;
  readonly agent: AgentRow;
  readonly credential: CredentialRow | null;
  readonly model: ModelRow | null;
  readonly assigned: readonly ToolRow[];
  readonly granted: readonly string[];
  readonly resourceScope: readonly string[];
  readonly limits: Agent["limits"];
  readonly grantsDigest: string;
}

export interface ValidateOptions {
  readonly resourceScope?: readonly string[] | undefined;
  /** What to throw for a soft-deleted agent: tasks answer 404 (as before), conversations `AGENT_DELETED` (FR-021). */
  readonly onDeleted?: "not_found" | "agent_deleted";
}

export interface InsertExecutionInput {
  /** Raw text; redacted here. For a turn: the first message / the handoff task text. */
  readonly task: string;
  readonly leaseMode: "upfront" | "deferred";
  /** Present for conversation turns (spec 003); freezes `turnConfig` into the agent snapshot (R13). */
  readonly conversation?: { readonly id: string; readonly turnNumber: number; readonly kind: "reply" | "handoff" };
  /** Transcript entries to insert (version 1..n). Default: the task as one `user` entry. */
  readonly initialEntries?: readonly TranscriptEntry[];
  /** Extra audit details for `execution.submitted`. */
  readonly auditDetails?: Record<string, unknown>;
  /** For a handoff turn: no tools at all. */
  readonly noTools?: boolean;
}

const stable = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v !== null && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${stable(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
};

/**
 * The one place that validates a submission and creates an execution (spec 003, T029). Tasks (`ExecutionsService.submit`) and
 * conversation turns share it, so a turn is subject to exactly the same checks, limits, redaction and audit as a task (FR-010).
 */
@Injectable()
export class SubmissionCore {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(EventWriterService) private readonly events: EventWriterService,
    @Inject(LifecycleService) private readonly lifecycle: LifecycleService,
    @Inject(LeaseSchedulerService) private readonly scheduler: LeaseSchedulerService,
    @Inject(RedactionService) private readonly redaction: RedactionService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /** Reads the agent, credential, model, tools and grants and applies the submission checks (FR-010). Throws the task wording. */
  async validate(ownerId: string, agentId: string, options: ValidateOptions = {}): Promise<ValidatedSubmission> {
    const agent = (await this.db.select().from(agents).where(and(eq(agents.id, agentId), eq(agents.ownerId, ownerId))).limit(1))[0];
    if (!agent) throw notFound("Agent");
    if (agent.deletedAt) {
      if (options.onDeleted === "agent_deleted") throw new NexusError("AGENT_DELETED", "This agent was deleted; its conversations are read-only");
      throw notFound("Agent");
    }

    const credential = agent.providerCredentialId
      ? ((await this.db.select().from(providerCredentials).where(eq(providerCredentials.id, agent.providerCredentialId)).limit(1))[0] ?? null)
      : null;
    const model =
      credential && agent.modelId
        ? ((await this.db.select().from(modelCatalogEntries).where(and(eq(modelCatalogEntries.providerCredentialId, credential.id), eq(modelCatalogEntries.modelId, agent.modelId))).limit(1))[0] ?? null)
        : null;
    const assigned = await this.db.select({ tool: tools }).from(agentToolAssignments).innerJoin(tools, eq(tools.id, agentToolAssignments.toolId)).where(eq(agentToolAssignments.agentId, agentId));
    const grantRows = await this.db
      .select({ grant: permissionGrants, resource: resources })
      .from(permissionGrants)
      .innerJoin(resources, eq(resources.id, permissionGrants.resourceId))
      .where(and(eq(permissionGrants.agentId, agentId), isNull(permissionGrants.revokedAt), isNull(resources.deletedAt)));
    const toolGrantRows = await this.db
      .select({ toolId: permissionGrants.toolId, capabilities: permissionGrants.capabilities, restrictions: permissionGrants.restrictions })
      .from(permissionGrants)
      .where(and(eq(permissionGrants.agentId, agentId), eq(permissionGrants.targetKind, "tool"), isNull(permissionGrants.revokedAt)));

    const verdict = validateSubmission({
      agent: { enabled: agent.enabled, providerCredentialId: agent.providerCredentialId, modelId: agent.modelId, toolKeys: assigned.map((a) => a.tool.key) },
      credential: credential ? { id: credential.id, status: credential.status as ProviderStatus } : null,
      model: model ? { modelId: model.modelId, available: model.available } : null,
      toolGrants: toolGrantRows.flatMap((g) => (g.toolId ? [{ toolId: g.toolId, capabilities: g.capabilities }] : [])),
      tools: assigned.map((a) => ({ id: a.tool.id, key: a.tool.key, kind: a.tool.kind as "global" | "resource" | "mcp", capabilityKey: a.tool.capabilityKey, resourceType: a.tool.resourceType as ResourceType | null })),
      resources: grantRows.map((g) => ({ id: g.resource.id, type: g.resource.type as ResourceType })),
      grants: grantRows.map((g) => ({ resourceId: g.resource.id, capabilities: g.grant.capabilities })),
      resourceScope: options.resourceScope === undefined ? undefined : [...options.resourceScope],
    });
    if (!verdict.ok) throw new NexusError(verdict.code, verdict.message, verdict.context ? { context: verdict.context } : {});

    const granted = [...new Set(grantRows.map((g) => g.resource.id))];
    const resourceScope = options.resourceScope === undefined ? granted : options.resourceScope.filter((id) => granted.includes(id));
    const limits: Agent["limits"] = { maxSteps: agent.limitMaxSteps, maxDurationS: agent.limitMaxDurationS, maxSpendUsd: agent.limitMaxSpendUsd === null ? null : Number(agent.limitMaxSpendUsd) };
    const grantsDigest = createHash("sha256")
      .update(
        stable([
          ...grantRows.map((g) => ["resource", g.resource.id, [...g.grant.capabilities].sort(), g.grant.restrictions]),
          ...toolGrantRows.map((g) => ["tool", g.toolId, [...g.capabilities].sort(), g.restrictions]),
        ].sort((a, b) => stable(a).localeCompare(stable(b)))),
      )
      .digest("hex");

    return { ownerId, agent, credential, model, assigned: assigned.map((a) => a.tool), granted, resourceScope, limits, grantsDigest };
  }

  /** Digest of the agent's prompt settings (an absent row = the defaults): lets a conversation say "the prompt changed" (FR-020). */
  private async promptDigest(ctx: TxContext, agentId: string): Promise<string> {
    const s = (await ctx.tx.select().from(agentPromptSettings).where(eq(agentPromptSettings.agentId, agentId)).limit(1))[0];
    return promptSettingsDigest({
      baseMode: s?.baseMode ?? "default", customText: s?.customText ?? null, remindersEnabled: s?.remindersEnabled ?? true, lessonReview: s?.lessonReview ?? false,
      memoryCeiling: s?.memoryCeiling ?? 200, toolSelectionEnabled: s?.toolSelectionEnabled ?? true, toolLimitCount: s?.toolLimitCount ?? 12,
      toolLimitTokens: s?.toolLimitTokens ?? 1500, pinnedToolKeys: s?.pinnedToolKeys ?? [],
    });
  }

  /** Persists a `queued` execution, its first transcript entries, the state event and the `execution.submitted` audit record. */
  async insertExecution(ctx: TxContext, v: ValidatedSubmission, input: InsertExecutionInput): Promise<string> {
    const id = uuidv7();
    const task = this.redaction.redact(input.task);
    const toolKeys = v.assigned.map((t) => t.key).sort();
    const entries = input.initialEntries ?? [{ role: "user" as const, content: [{ type: "text" as const, text: task }] }];
    await ctx.tx.insert(executions).values({
      id,
      ownerId: v.ownerId,
      agentId: v.agent.id,
      agentSnapshot: {
        name: v.agent.name,
        modelId: v.agent.modelId,
        providerKind: v.credential?.kind ?? null,
        providerCredentialId: v.credential?.id ?? null,
        instructionsSha256: createHash("sha256").update(v.agent.instructions).digest("hex"),
        toolKeys,
        limits: v.limits,
        agentVersion: v.agent.version,
        grantsDigest: v.grantsDigest,
        promptDigest: await this.promptDigest(ctx, v.agent.id),
        ...(input.conversation ? { turnConfig: { instructions: v.agent.instructions, modelSettings: v.agent.modelSettings, toolKeys: input.noTools ? [] : toolKeys } } : {}),
      },
      task,
      state: "queued",
      activity: "idle",
      resourceScope: [...v.resourceScope],
      limits: v.limits,
      usage: emptyUsage(),
      transcriptVersion: entries.length,
      leaseMode: input.leaseMode,
      ...(input.conversation ? { conversationId: input.conversation.id, turnNumber: input.conversation.turnNumber, turnKind: input.conversation.kind } : {}),
    });
    // The task is the first transcript entry: a runner's claim always receives the complete conversation.
    for (const [i, entry] of entries.entries()) {
      await ctx.tx.insert(transcriptEntries).values({ executionId: id, version: i + 1, role: entry.role, content: entry.content });
    }
    await ctx.emit(id, { type: "execution.state_changed", actor: "platform", payload: { from: null, to: "queued", activity: "idle" } });
    await this.audit.record(
      { actorKind: "user", actorId: v.ownerId, action: "execution.submitted", targetKind: "execution", targetId: id, executionId: id, outcome: "success", details: { agentId: v.agent.id, ...(input.auditDetails ?? {}) } },
      ctx.tx,
    );
    return id;
  }

  /**
   * Hands the committed `queued` execution to the scheduler. Without a queue it can never run: it is failed visibly instead of
   * being left queued forever, and the caller gets a 503.
   */
  async admitOrFail(id: string): Promise<void> {
    try {
      await this.scheduler.admit(id);
    } catch {
      await this.events.run(async (ctx) => {
        const row = await this.lifecycle.lock(ctx.tx, id);
        await this.lifecycle.failExecution(ctx, row, { code: "INTERNAL_ERROR", message: "The job queue is unavailable; the execution was not dispatched" });
      });
      throw new NexusError("INTERNAL_ERROR", "The job queue is unavailable", { status: 503 });
    }
  }
}
