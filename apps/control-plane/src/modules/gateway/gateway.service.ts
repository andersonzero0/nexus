import { Inject, Injectable } from "@nestjs/common";
import { Ajv, type ValidateFunction } from "ajv";
import addFormats from "ajv-formats";
import type { ToolCallRequest, ToolCallResponse, ToolResultContent } from "@nexus/contracts";
import { evaluateLimits, uuidv7 } from "@nexus/domain";
import { and, eq } from "drizzle-orm";
import { NexusError } from "../../common/errors.js";
import { isUniqueViolation } from "../../common/pg-errors.js";
import { BLOB_STORE, type BlobStore } from "../../infra/blob/blob-store.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { agentToolAssignments, agents, executionSteps, executions, resources, toolInvocations, tools } from "../../infra/db/schema/index.js";
import { RedactionService } from "../../infra/redaction/redaction.module.js";
import { AuditService } from "../audit/audit.service.js";
import { MemoryService } from "../memory/memory.service.js";
import { EventWriterService, type TxContext } from "../executions/event-writer.service.js";
import type { ExecutionRow } from "../executions/execution-mapper.js";
import { AUTHORIZER, type Authorizer } from "./authorizer.js";
import { GLOBAL_TOOL_EXECUTORS, ToolExecutionError } from "./global-tools/global-tools.js";
import { maskPointers } from "./json-pointer.js";

export const MODEL_OUTPUT_LIMIT = 32 * 1024;
export const FULL_OUTPUT_LIMIT = 10 * 1024 * 1024;
export const PARAMS_BLOB_THRESHOLD = 64 * 1024;
const EXECUTE_TIMEOUT_MS = 30_000;
const TRUNCATION_MARKER = "\n…[output truncated]";

type InvocationRow = typeof toolInvocations.$inferSelect;
type ToolRow = typeof tools.$inferSelect;

interface Prepared {
  readonly response?: ToolCallResponse;
  readonly run?: { invocationId: string; tool: ToolRow; input: Record<string, unknown> };
}

/**
 * The single Tool Gateway (T099, Principles I/III/VIII): the runtime only *requests*; this decides and executes.
 * Algorithm = contracts/runtime-gateway.md §4 steps 1–9, one short transaction per state change, events for each.
 */
@Injectable()
export class GatewayService {
  private readonly ajv = new Ajv({ allErrors: true, strict: false });
  private readonly validators = new Map<string, ValidateFunction>();

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(EventWriterService) private readonly events: EventWriterService,
    @Inject(AUTHORIZER) private readonly authorizer: Authorizer,
    @Inject(RedactionService) private readonly redaction: RedactionService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(BLOB_STORE) private readonly blobs: BlobStore,
    @Inject(MemoryService) private readonly memory: MemoryService,
  ) {
    addFormats.default(this.ajv);
  }

  /** `POST /executions/:id/tool-calls` */
  async callTool(execution: ExecutionRow, req: ToolCallRequest): Promise<ToolCallResponse> {
    const expectedKey = `${execution.id}:${req.toolCallId}`;
    if (req.idempotencyKey !== expectedKey) {
      throw new NexusError("VALIDATION_FAILED", "idempotencyKey must be `${executionId}:${toolCallId}`", { issues: [{ path: ["idempotencyKey"], message: "mismatch" }] });
    }
    // 1. idempotency: never re-execute a known call
    const known = await this.find(req.idempotencyKey);
    if (known) return this.respond(known);

    let prepared: Prepared;
    try {
      prepared = await this.prepare(execution, req);
    } catch (e) {
      if (isUniqueViolation(e)) {
        const raced = await this.find(req.idempotencyKey);
        if (raced) return this.respond(raced);
      }
      throw e;
    }
    if (prepared.response) return prepared.response;
    const run = prepared.run;
    if (!run) throw new Error("gateway invariant: no response and no run");
    return this.execute(execution, run.invocationId, run.tool, run.input);
  }

  /** `GET /executions/:id/tool-calls/:idempotencyKey` — poll for the resolution of a held / pending call. */
  async poll(executionId: string, idempotencyKey: string): Promise<ToolCallResponse> {
    if (!idempotencyKey.startsWith(`${executionId}:`)) throw new NexusError("NOT_FOUND", "Tool call not found");
    const inv = await this.find(idempotencyKey);
    if (!inv || inv.executionId !== executionId) throw new NexusError("NOT_FOUND", "Tool call not found");
    return this.respond(inv);
  }

  private async find(key: string): Promise<InvocationRow | undefined> {
    return (await this.db.select().from(toolInvocations).where(eq(toolInvocations.idempotencyKey, key)).limit(1))[0];
  }

  private async respond(inv: InvocationRow): Promise<ToolCallResponse> {
    switch (inv.status) {
      case "succeeded":
        return { status: "succeeded", invocationId: inv.id, result: { content: (inv.resultSummary ?? []) as ToolResultContent }, truncated: inv.truncated };
      case "failed":
        return { status: "failed", invocationId: inv.id, error: inv.error ?? { code: "TOOL_ERROR", message: "The tool failed" } };
      case "outcome_unknown":
        return { status: "failed", invocationId: inv.id, error: { code: "OUTCOME_UNKNOWN", message: "The platform restarted while this call ran; its outcome is unknown" } };
      case "denied":
      case "rejected":
        return { status: "denied", invocationId: inv.id, reason: inv.decisionReason ?? "denied" };
      case "cancelled":
        return { status: "cancelled", invocationId: inv.id };
      case "held":
        return { status: "held", invocationId: inv.id, reason: "resource_unavailable", retryAfterMs: 1000 };
      case "awaiting_approval":
        return inv.approvalRequestId
          ? { status: "pending_approval", invocationId: inv.id, approvalRequestId: inv.approvalRequestId }
          : { status: "held", invocationId: inv.id, reason: "resource_unavailable", retryAfterMs: 1000 };
      default: {
        // requested / executing: a concurrent duplicate. Wait for the first call to resolve instead of re-running it.
        const deadline = Date.now() + EXECUTE_TIMEOUT_MS + 5000;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 200));
          const cur = await this.find(inv.idempotencyKey);
          if (cur && cur.status !== "requested" && cur.status !== "executing") return this.respond(cur);
        }
        return { status: "failed", invocationId: inv.id, error: { code: "OUTCOME_UNKNOWN", message: "The call did not finish in time" } };
      }
    }
  }

  // ---- steps 2–7: gate, record, resolve, validate, authorize ---------------------------------------------------

  private async prepare(execRow: ExecutionRow, req: ToolCallRequest): Promise<Prepared> {
    return this.events.run(async (ctx): Promise<Prepared> => {
      const exec = (await ctx.tx.select().from(executions).where(eq(executions.id, execRow.id)).for("update").limit(1))[0];
      if (!exec) throw new NexusError("NOT_FOUND", "Execution not found");
      const invocationId = uuidv7();
      const base = { id: invocationId, executionId: exec.id, stepId: req.stepId, toolCallId: req.toolCallId, idempotencyKey: req.idempotencyKey, toolKey: req.toolKey };

      // 2. execution gate
      if (exec.state !== "running") {
        await ctx.tx.insert(toolInvocations).values({ ...base, params: {}, status: "failed", error: { code: "INVALID_TRANSITION", message: `Execution is ${exec.state}` }, endedAt: new Date() });
        return { response: { status: "failed", invocationId, error: { code: "INVALID_TRANSITION", message: `Execution is ${exec.state}` } } };
      }
      if (exec.cancelRequestedAt) {
        await ctx.tx.insert(toolInvocations).values({ ...base, params: {}, status: "cancelled", endedAt: new Date() });
        return { response: { status: "cancelled", invocationId } };
      }
      const hit = evaluateLimits({ limits: exec.limits, stepsCompleted: exec.stepCount, startedAt: exec.startedAt ?? exec.createdAt, now: new Date(), spendUsd: exec.usage.estCostUsd ?? 0 });
      if (hit && hit.limit !== "max_steps") {
        // max_steps is counted per completed model step and enforced at step boundaries; duration/spend stop tool use now
        await ctx.tx.insert(toolInvocations).values({ ...base, params: {}, status: "failed", error: { code: "LIMIT_REACHED", message: `Limit reached: ${hit.limit}` }, endedAt: new Date() });
        return { response: { status: "failed", invocationId, error: { code: "LIMIT_REACHED", message: `Limit reached: ${hit.limit}` } } };
      }

      const step = (await ctx.tx.select({ id: executionSteps.id }).from(executionSteps).where(and(eq(executionSteps.id, req.stepId), eq(executionSteps.executionId, exec.id))).limit(1))[0];
      if (!step) throw new NexusError("NOT_FOUND", "Step not found for this execution");

      // tool lookup (needed for masking before the `requested` record)
      const tool = (await ctx.tx.select().from(tools).where(eq(tools.key, req.toolKey)).limit(1))[0];
      const masked = tool ? maskPointers(req.input, tool.sensitiveParams) : req.input;
      const safe = this.redaction.redactJson(masked);
      let params: unknown = safe;
      let paramsBlobId: string | null = null;
      if (JSON.stringify(safe ?? null).length > PARAMS_BLOB_THRESHOLD) {
        const blob = await this.blobs.put({ kind: "tool_params", contentType: "application/json", data: Buffer.from(JSON.stringify(safe)) });
        paramsBlobId = blob.id;
        params = { _truncated: true, note: "parameters exceeded 64 KB and are stored separately" };
      }

      // 3. record `requested`
      await ctx.tx.insert(toolInvocations).values({
        ...base,
        toolId: tool?.id ?? null,
        capabilityKey: tool?.capabilityKey ?? null,
        params,
        paramsBlobId,
        status: "requested",
        safeToRetry: tool?.safeToRetry ?? false,
      });
      await ctx.emit(exec.id, {
        type: "tool.requested",
        actor: "agent",
        stepId: req.stepId,
        toolInvocationId: invocationId,
        payload: { toolKey: req.toolKey, ...(tool?.capabilityKey ? { capabilityKey: tool.capabilityKey } : {}), paramsMasked: params },
      });
      await this.setActivity(ctx, exec, "requesting_tool");

      const deny = async (reason: string, code: string): Promise<Prepared> => {
        await ctx.tx.update(toolInvocations).set({ status: "denied", decision: "denied", decisionReason: reason, endedAt: new Date() }).where(eq(toolInvocations.id, invocationId));
        await ctx.emit(exec.id, { type: "tool.denied", actor: "platform", stepId: req.stepId, toolInvocationId: invocationId, payload: { reason, code } });
        await this.audit.record(
          { actorKind: "agent", actorId: exec.agentId, action: "operation.denied", targetKind: "tool", targetId: tool?.id ?? null, executionId: exec.id, outcome: "denied", details: { toolKey: req.toolKey, reason, code } },
          ctx.tx,
        );
        return { response: { status: "denied", invocationId, reason } };
      };
      const fail = async (code: string, message: string): Promise<Prepared> => {
        await ctx.tx.update(toolInvocations).set({ status: "failed", error: { code, message }, endedAt: new Date() }).where(eq(toolInvocations.id, invocationId));
        await ctx.emit(exec.id, { type: "tool.failed", actor: "platform", stepId: req.stepId, toolInvocationId: invocationId, payload: { durationMs: 0, error: { code, message } } });
        return { response: { status: "failed", invocationId, error: { code, message } } };
      };

      // 4. tool resolution: exists, enabled, assigned to the agent
      if (!tool) return deny(`unknown tool ${req.toolKey}`, "TOOL_UNKNOWN");
      if (!tool.enabled) return deny(`tool ${tool.key} is disabled`, "TOOL_DISABLED");
      const assigned = (await ctx.tx.select().from(agentToolAssignments).where(and(eq(agentToolAssignments.agentId, exec.agentId), eq(agentToolAssignments.toolId, tool.id))).limit(1))[0];
      const agent = (await ctx.tx.select({ deletedAt: agents.deletedAt, memoryMode: agents.memoryMode }).from(agents).where(eq(agents.id, exec.agentId)).limit(1))[0];
      if (!assigned || !agent) return deny(`tool ${tool.key} is not assigned to this agent`, "TOOL_NOT_ASSIGNED");
      if (tool.key.startsWith("memory.") && agent.memoryMode !== "persistent") return deny(`tool ${tool.key} requires persistent memory`, "TOOL_UNAVAILABLE");

      // 5. input validation against the tool's JSON Schema
      const input = (req.input ?? {}) as Record<string, unknown>;
      const validate = this.validatorFor(tool);
      if (!validate(input)) {
        const msg = (validate.errors ?? []).map((e) => `${e.instancePath || "input"} ${e.message ?? "is invalid"}`).join("; ");
        return fail("INVALID_INPUT", this.redaction.redact(msg || "input does not match the tool schema"));
      }

      // 6. resource resolution (resource-bound tools)
      let resourceId: string | null = null;
      if (tool.kind !== "global") {
        const resolved = await this.resolveResource(ctx, exec, tool, input);
        if ("failure" in resolved) return resolved.failure === "ambiguous" ? fail("RESOURCE_AMBIGUOUS", resolved.message) : deny(resolved.message, "RESOURCE_NOT_IN_SCOPE");
        resourceId = resolved.resourceId;
        await ctx.tx.update(toolInvocations).set({ resourceId }).where(eq(toolInvocations.id, invocationId));
      }

      // 7. authorize with CURRENT grants/policies (default deny)
      const decision = await this.authorizer.authorize({ execution: exec, tool, assigned: true, resourceId, input });
      if (decision.kind === "deny") return deny(decision.reason, decision.code);
      if (decision.kind === "hold") {
        await ctx.tx.update(toolInvocations).set({ status: "held", decision: "held", decisionReason: decision.reason }).where(eq(toolInvocations.id, invocationId));
        await ctx.emit(exec.id, { type: "tool.held", actor: "platform", stepId: req.stepId, toolInvocationId: invocationId, payload: { reason: decision.reason } });
        return { response: { status: "held", invocationId, reason: decision.reason, retryAfterMs: 1000 } };
      }
      if (decision.kind === "require_approval") {
        // Approvals are delivered in US4; until an approval authorizer exists nothing returns this.
        return deny("approval flow is not available", "APPROVAL_UNAVAILABLE");
      }

      await ctx.tx
        .update(toolInvocations)
        .set({ status: "executing", decision: "allowed", startedAt: new Date(), ...(decision.grantId ? { grantId: decision.grantId } : {}) })
        .where(eq(toolInvocations.id, invocationId));
      await ctx.emit(exec.id, { type: "tool.authorized", actor: "platform", stepId: req.stepId, toolInvocationId: invocationId, payload: { decision: "allowed", ...(decision.grantId ? { grantId: decision.grantId } : {}) } });
      await ctx.emit(exec.id, { type: "tool.executing", actor: "platform", stepId: req.stepId, toolInvocationId: invocationId, payload: {} });
      await this.setActivity(ctx, exec, "executing");
      return { run: { invocationId, tool, input } };
    });
  }

  private async setActivity(ctx: TxContext, exec: ExecutionRow, activity: ExecutionRow["activity"]): Promise<void> {
    if (exec.activity === activity) return;
    await ctx.tx.update(executions).set({ activity }).where(eq(executions.id, exec.id));
    await ctx.emit(exec.id, { type: "execution.activity_changed", actor: "platform", payload: { activity } });
    exec.activity = activity;
  }

  private validatorFor(tool: ToolRow): ValidateFunction {
    const key = `${tool.id}:${JSON.stringify(tool.inputSchema)}`;
    let v = this.validators.get(key);
    if (!v) {
      v = this.ajv.compile(tool.inputSchema);
      this.validators.set(key, v);
    }
    return v;
  }

  /** Step 6: resource-bound tools name a target `resourceId`, or use the single in-scope resource of their type. */
  private async resolveResource(ctx: TxContext, exec: ExecutionRow, tool: ToolRow, input: Record<string, unknown>): Promise<{ resourceId: string } | { failure: "ambiguous" | "scope"; message: string }> {
    const candidates = await ctx.tx.select().from(resources).where(and(eq(resources.ownerId, exec.ownerId), eq(resources.type, tool.resourceType ?? "")));
    const live = candidates.filter((r) => r.deletedAt === null && exec.resourceScope.includes(r.id));
    const named = typeof input["resourceId"] === "string" ? input["resourceId"] : undefined;
    if (named !== undefined) {
      const hit = live.find((r) => r.id === named);
      return hit ? { resourceId: hit.id } : { failure: "scope", message: "the named resource is not in this execution's scope" };
    }
    if (live.length === 1 && live[0]) return { resourceId: live[0].id };
    if (live.length === 0) return { failure: "scope", message: `no in-scope ${tool.resourceType ?? "resource"} is available to this execution` };
    return { failure: "ambiguous", message: `several ${tool.resourceType ?? "resource"}s are in scope; pass resourceId` };
  }

  // ---- step 8–9: execute and confirm ----------------------------------------------------------------------

  private async execute(execution: ExecutionRow, invocationId: string, tool: ToolRow, input: Record<string, unknown>): Promise<ToolCallResponse> {
    const executionId = execution.id;
    const started = Date.now();
    const exec = tool.key.startsWith("memory.")
      ? (i: Record<string, unknown>) => this.memory.executeTool(tool.key, i, { agentId: execution.agentId, executionId })
      : GLOBAL_TOOL_EXECUTORS[tool.key];
    let text: string | undefined;
    let failure: { code: string; message: string } | undefined;
    try {
      if (!exec) throw new ToolExecutionError("TOOL_UNAVAILABLE", `No executor is registered for ${tool.key}`);
      text = await Promise.race([
        exec(input),
        new Promise<never>((_, rej) => setTimeout(() => { rej(new ToolExecutionError("TOOL_TIMEOUT", `${tool.key} timed out`)); }, EXECUTE_TIMEOUT_MS).unref()),
      ]);
    } catch (e) {
      failure = e instanceof ToolExecutionError ? { code: e.code, message: e.message } : { code: "TOOL_ERROR", message: "The tool failed unexpectedly" };
    }
    const durationMs = Date.now() - started;

    if (failure || text === undefined) {
      const err = failure ?? { code: "TOOL_ERROR", message: "The tool returned nothing" };
      const message = this.redaction.redact(err.message);
      await this.events.run(async (ctx) => {
        await ctx.tx.update(toolInvocations).set({ status: "failed", error: { code: err.code, message }, endedAt: new Date() }).where(eq(toolInvocations.id, invocationId));
        await ctx.emit(executionId, { type: "tool.failed", actor: "platform", toolInvocationId: invocationId, payload: { durationMs, error: { code: err.code, message } } });
      });
      return { status: "failed", invocationId, error: { code: err.code, message } };
    }

    // Output is untrusted data: redact, cap what the model sees (32 KB) and keep up to 10 MB aside.
    let full = this.redaction.redact(text);
    if (Buffer.byteLength(full) > FULL_OUTPUT_LIMIT) full = full.slice(0, FULL_OUTPUT_LIMIT);
    const truncated = Buffer.byteLength(full) > MODEL_OUTPUT_LIMIT;
    const forModel = truncated ? `${Buffer.from(full).subarray(0, MODEL_OUTPUT_LIMIT).toString("utf8")}${TRUNCATION_MARKER}` : full;
    const content: ToolResultContent = [{ type: "text", text: forModel }];
    const blob = truncated ? await this.blobs.put({ kind: "tool_output", contentType: "text/plain; charset=utf-8", data: Buffer.from(full) }) : undefined;

    await this.events.run(async (ctx) => {
      await ctx.tx
        .update(toolInvocations)
        .set({ status: "succeeded", resultSummary: content, truncated, resultBlobId: blob?.id ?? null, endedAt: new Date() })
        .where(eq(toolInvocations.id, invocationId));
      await ctx.emit(executionId, {
        type: "tool.succeeded",
        actor: "platform",
        toolInvocationId: invocationId,
        payload: { durationMs, resultSummary: forModel.slice(0, 2000), truncated },
      });
    });
    return { status: "succeeded", invocationId, result: { content }, truncated };
  }
}
