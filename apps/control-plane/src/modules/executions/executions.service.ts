import { createHash } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import type { Agent, ExecutionSubmit, ExecutionSubmitted, ProviderStatus, ResourceType } from "@nexus/contracts";
import { uuidv7, validateSubmission } from "@nexus/domain";
import { and, eq, isNull } from "drizzle-orm";
import { NexusError, notFound } from "../../common/errors.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import {
  agentToolAssignments,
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
import { EventWriterService } from "./event-writer.service.js";
import { emptyUsage } from "./execution-mapper.js";
import { LifecycleService } from "./lifecycle.service.js";

@Injectable()
export class ExecutionsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(EventWriterService) private readonly events: EventWriterService,
    @Inject(LifecycleService) private readonly lifecycle: LifecycleService,
    @Inject(LeaseSchedulerService) private readonly scheduler: LeaseSchedulerService,
    @Inject(RedactionService) private readonly redaction: RedactionService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /** `POST /agents/:id/executions` (FR-012, FR-015): validate → persist `queued` → enqueue → `202` immediately. */
  async submit(ownerId: string, agentId: string, body: ExecutionSubmit): Promise<ExecutionSubmitted> {
    const agent = (await this.db.select().from(agents).where(and(eq(agents.id, agentId), eq(agents.ownerId, ownerId), isNull(agents.deletedAt))).limit(1))[0];
    if (!agent) throw notFound("Agent");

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

    const toolGrantRows = await this.db.select({ toolId: permissionGrants.toolId, capabilities: permissionGrants.capabilities }).from(permissionGrants).where(and(eq(permissionGrants.agentId, agentId), eq(permissionGrants.targetKind, "tool"), isNull(permissionGrants.revokedAt)));
    const verdict = validateSubmission({
      agent: { enabled: agent.enabled, providerCredentialId: agent.providerCredentialId, modelId: agent.modelId, toolKeys: assigned.map((a) => a.tool.key) },
      credential: credential ? { id: credential.id, status: credential.status as ProviderStatus } : null,
      model: model ? { modelId: model.modelId, available: model.available } : null,
      toolGrants: toolGrantRows.flatMap((g) => (g.toolId ? [{ toolId: g.toolId, capabilities: g.capabilities }] : [])),
      tools: assigned.map((a) => ({ id: a.tool.id, key: a.tool.key, kind: a.tool.kind as "global" | "resource" | "mcp", capabilityKey: a.tool.capabilityKey, resourceType: a.tool.resourceType as ResourceType | null })),
      resources: grantRows.map((g) => ({ id: g.resource.id, type: g.resource.type as ResourceType })),
      grants: grantRows.map((g) => ({ resourceId: g.resource.id, capabilities: g.grant.capabilities })),
      resourceScope: body.resourceScope,
    });
    if (!verdict.ok) throw new NexusError(verdict.code, verdict.message, verdict.context ? { context: verdict.context } : {});

    const granted = [...new Set(grantRows.map((g) => g.resource.id))];
    const resourceScope = body.resourceScope === undefined ? granted : body.resourceScope.filter((id) => granted.includes(id));
    const task = this.redaction.redact(body.task);
    const id = uuidv7();
    const limits: Agent["limits"] = { maxSteps: agent.limitMaxSteps, maxDurationS: agent.limitMaxDurationS, maxSpendUsd: agent.limitMaxSpendUsd === null ? null : Number(agent.limitMaxSpendUsd) };

    await this.events.run(async (ctx) => {
      await ctx.tx.insert(executions).values({
        id,
        ownerId,
        agentId,
        agentSnapshot: {
          name: agent.name,
          modelId: agent.modelId,
          providerKind: credential?.kind ?? null,
          providerCredentialId: credential?.id ?? null,
          instructionsSha256: createHash("sha256").update(agent.instructions).digest("hex"),
          toolKeys: assigned.map((a) => a.tool.key).sort(),
          limits,
        },
        task,
        state: "queued",
        activity: "idle",
        resourceScope,
        limits,
        usage: emptyUsage(),
        transcriptVersion: 1,
      });
      // The task is the first transcript entry: a runner's claim always receives the complete conversation.
      await ctx.tx.insert(transcriptEntries).values({ executionId: id, version: 1, role: "user", content: [{ type: "text", text: task }] });
      await ctx.emit(id, { type: "execution.state_changed", actor: "platform", payload: { from: null, to: "queued", activity: "idle" } });
      await this.audit.record({ actorKind: "user", actorId: ownerId, action: "execution.submitted", targetKind: "execution", targetId: id, executionId: id, outcome: "success", details: { agentId } }, ctx.tx);
    });

    try {
      await this.scheduler.admit(id);
    } catch {
      // Without a queue the execution can never run: fail it visibly instead of leaving it queued forever.
      await this.events.run(async (ctx) => {
        const row = await this.lifecycle.lock(ctx.tx, id);
        await this.lifecycle.failExecution(ctx, row, { code: "INTERNAL_ERROR", message: "The job queue is unavailable; the execution was not dispatched" });
      });
      throw new NexusError("INTERNAL_ERROR", "The job queue is unavailable", { status: 503 });
    }
    return { executionId: id, state: "queued" };
  }
}
