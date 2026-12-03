import { Inject, Injectable, Logger } from "@nestjs/common";
import { Ajv, type ValidateFunction } from "ajv";
import addFormats from "ajv-formats";
import { HANDOFF_NO_TOOLS, RUN_AIDS, describeResourceType, type ToolManifestEntry, isHostSecurityRejection, type CapabilityKey, type CaptureSource, type ResourceType, type ToolCallRequest, type ToolCallResponse, type ToolResultContent } from "@nexus/contracts";
import { PERMISSION_DENIAL_CODES, closestTools, evaluateLimits, excerpt, outputRef, isNameRejection, quotedNames, uuidv7 } from "@nexus/domain";
import { withSpan } from "@nexus/telemetry";
import { and, eq, isNull } from "drizzle-orm";
import { NexusError } from "../../common/errors.js";
import { isUniqueViolation } from "../../common/pg-errors.js";
import { BLOB_STORE, type BlobStore } from "../../infra/blob/blob-store.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { agentToolAssignments, agents, executionSteps, executions, permissionGrants, resourceLeases, resources, toolInvocations, tools, userSettings, visualCaptures } from "../../infra/db/schema/index.js";
import { RedactionService } from "../../infra/redaction/redaction.module.js";
import { AuditService } from "../audit/audit.service.js";
import { MemoryService } from "../memory/memory.service.js";
import { fail as adapterFail, type AdapterContext, type AdapterRegistry, type OperationResult, type ResourceRecord } from "../adapters/adapter.js";
import { captureSourceFor, imageSize } from "./result-images.js";
import { EnvironmentsService } from "../environments/environments.service.js";
import { EventWriterService, type TxContext } from "../executions/event-writer.service.js";
import { InFlightOperations } from "../executions/in-flight.registry.js";
import { HostBridgeService } from "../host/host-bridge.service.js";
import { LeasesService } from "../leases/leases.service.js";
import { McpSessions } from "../integrations/mcp-sessions.service.js";
import type { ExecutionRow } from "../executions/execution-mapper.js";
import { ApprovalFlow } from "./approval-flow.js";
import { AUTHORIZER, type Authorizer } from "./authorizer.js";
import { GLOBAL_TOOL_EXECUTORS, ToolExecutionError } from "./global-tools/global-tools.js";
import { registerPlatformAid, requirePlatformAid } from "./platform-aids.js";
import { PromptAidError, PromptAssemblyService } from "../prompt/prompt-assembly.service.js";
import { RunPromptRepository } from "../prompt/run-prompt.repository.js";
import { maskPointers } from "../../common/json-pointer.js";

export const ADAPTER_REGISTRY = Symbol("NEXUS_ADAPTER_REGISTRY");
export const MODEL_OUTPUT_LIMIT = 32 * 1024;
export const FULL_OUTPUT_LIMIT = 10 * 1024 * 1024;
export const PARAMS_BLOB_THRESHOLD = 64 * 1024;
const EXECUTE_TIMEOUT_MS = 30_000;
const RESOURCE_OP_TIMEOUT_MS = 60_000;
const TRUNCATION_MARKER = "\n…[output truncated]";

type InvocationRow = typeof toolInvocations.$inferSelect;

/** Adapter failures that are security decisions, not faults: they must be audited (host bridge codes, env-agent confinement, grant restrictions). */
const isSecurityRejection = (code: string): boolean => isHostSecurityRejection(code) || code === "RESTRICTION_VIOLATION" || code === "PATH_OUTSIDE_ROOT" || code === "CAPABILITY_REVOKED";

/** Key-order independent form for comparing JSON values. */
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v !== null && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, canonical(x)]));
  return v;
}
type ToolRow = typeof tools.$inferSelect;

interface Prepared {
  readonly response?: ToolCallResponse;
  readonly run?: { invocationId: string; tool: ToolRow; input: Record<string, unknown>; resourceId: string | null; grantId: string | null };
}

/**
 * The single Tool Gateway (T099, Principles I/III/VIII): the runtime only *requests*; this decides and executes.
 * Algorithm = contracts/runtime-gateway.md §4 steps 1–9, one short transaction per state change, events for each.
 */
/**
 * What a model that sent bad input needs to fix it: the fields the tool accepts, which are required, and which alternatives
 * exclude each other. A bare "must match exactly one schema in oneOf" teaches a small model nothing.
 */
export function schemaHint(schema: unknown): string {
  const s = (schema ?? {}) as { properties?: Record<string, unknown>; required?: readonly string[]; oneOf?: ReadonlyArray<{ required?: readonly string[] }>; anyOf?: ReadonlyArray<{ required?: readonly string[] }> };
  const fields = Object.keys(s.properties ?? {}).filter((k) => k !== "resourceId");
  const parts = [`Accepted fields: ${fields.join(", ")}`];
  if (s.required?.length) parts.push(`required: ${s.required.join(", ")}`);
  const alternatives = [...(s.oneOf ?? []), ...(s.anyOf ?? [])].map((o) => (o.required ?? []).join("+")).filter((a) => a.length > 0);
  if (alternatives.length > 0) parts.push(`give exactly one of: ${alternatives.join(" or ")}`);
  return `${parts.join("; ")}.`;
}

@Injectable()
export class GatewayService {
  private readonly logger = new Logger("Gateway");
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
    @Inject(ADAPTER_REGISTRY) private readonly adapters: AdapterRegistry,
    @Inject(EnvironmentsService) private readonly environments: EnvironmentsService,
    @Inject(ApprovalFlow) private readonly approvalFlow: ApprovalFlow,
    @Inject(InFlightOperations) private readonly inFlight: InFlightOperations,
    @Inject(HostBridgeService) private readonly hostBridge: HostBridgeService,
    @Inject(McpSessions) private readonly mcp: McpSessions,
    @Inject(LeasesService) private readonly leases: LeasesService,
    @Inject(RunPromptRepository) private readonly runPrompts: RunPromptRepository,
    @Inject(PromptAssemblyService) private readonly promptAssembly: PromptAssemblyService,
  ) {
    addFormats.default(this.ajv);
    // spec 004 platform aids; the logic lives with prompt assembly, the gateway only authorizes and dispatches
    registerPlatformAid("resources.list", async (input, ctx) => ({ text: await this.promptAssembly.listResources(ctx, input, this.db) }));
    registerPlatformAid("tools.find", async (input, ctx) => {
      const r = await this.promptAssembly.findTools(ctx, input, this.db);
      return { text: r.text, addedTools: r.added };
    });
    registerPlatformAid("output.read", async (input, ctx) => {
      try {
        return { text: await this.promptAssembly.readOutput(ctx, input, this.db) };
      } catch (e) {
        throw e instanceof PromptAidError ? new ToolExecutionError(e.code, e.message) : e;
      }
    });
  }

  private get adapterCtx(): AdapterContext {
    return { environments: { endpointsFor: (id) => this.environments.endpointsFor(id), agentToken: (id) => this.environments.agentToken(id) }, hostBridge: this.hostBridge, mcp: this.mcp };
  }

  /** `POST /executions/:id/tool-calls`. One span per call (identifiers only, never inputs or outputs); a no-op unless OTLP export is on. */
  callTool(execution: ExecutionRow, req: ToolCallRequest): Promise<ToolCallResponse> {
    return withSpan("tool.call", () => this.callToolInner(execution, req), { "nexus.execution_id": execution.id, "nexus.tool_key": req.toolKey });
  }

  private async callToolInner(execution: ExecutionRow, req: ToolCallRequest): Promise<ToolCallResponse> {
    const expectedKey = `${execution.id}:${req.toolCallId}`;
    if (req.idempotencyKey !== expectedKey) {
      throw new NexusError("VALIDATION_FAILED", "idempotencyKey must be `${executionId}:${toolCallId}`", { issues: [{ path: ["idempotencyKey"], message: "mismatch" }] });
    }
    // 1. idempotency: never re-execute a known call
    const known = await this.find(req.idempotencyKey);
    if (known?.status === "held") return this.resumeHeld(execution, known, req);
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
    const done = await this.execute(execution, run.invocationId, run.tool, run.input, run.resourceId, run.grantId);
    // spec 004 (R19): a call that succeeds after the reminder means the reminder worked
    if (done.status === "succeeded") await this.runPrompts.markRecovered(this.db, execution.id);
    return done;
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
        return { status: "held", invocationId: inv.id, reason: inv.decisionReason === "resource_in_use" ? "resource_in_use" : "resource_unavailable", retryAfterMs: 1000 };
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
      const exec = (await ctx.tx.select().from(executions).where(eq(executions.id, execRow.id)).for("no key update").limit(1))[0];
      if (!exec) throw new NexusError("NOT_FOUND", "Execution not found");
      const invocationId = uuidv7();
      const base = { id: invocationId, executionId: exec.id, stepId: req.stepId, toolCallId: req.toolCallId, idempotencyKey: req.idempotencyKey, toolKey: req.toolKey };

      // 2. execution gate. `waiting_for_approval` with the runner still attached = a sibling call of the same step
      // already queued an approval; this call is evaluated on its own merits.
      const runnerLive = exec.runnerId !== null && exec.runnerLeaseExpiresAt !== null && exec.runnerLeaseExpiresAt > new Date();
      if (exec.state !== "running" && !(exec.state === "waiting_for_approval" && runnerLive)) {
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

      let targetResourceId: string | null = null;
      const deny = async (reason: string, code: string): Promise<Prepared> => {
        await ctx.tx.update(toolInvocations).set({ status: "denied", decision: "denied", decisionReason: reason, endedAt: new Date() }).where(eq(toolInvocations.id, invocationId));
        await ctx.emit(exec.id, { type: "tool.denied", actor: "platform", stepId: req.stepId, toolInvocationId: invocationId, ...(targetResourceId ? { resourceId: targetResourceId } : {}), payload: { reason, code } });
        await this.audit.record(
          {
            actorKind: "agent", actorId: exec.agentId, action: "operation.denied", targetKind: "tool", targetId: tool?.id ?? null, executionId: exec.id, outcome: "denied",
            details: { toolKey: req.toolKey, reason, code, ...(tool?.capabilityKey ? { capabilityKey: tool.capabilityKey } : {}), ...(targetResourceId ? { resourceId: targetResourceId } : {}), params },
          },
          ctx.tx,
        );
        // spec 004 (R19): quality signals, written in the same transaction as the denial
        if (isNameRejection("denied", code)) await this.runPrompts.incrementNameRejections(ctx.tx, exec.id);
        if (PERMISSION_DENIAL_CODES.has(code)) await this.runPrompts.incrementPermissionDenials(ctx.tx, exec.id);
        return { response: { status: "denied", invocationId, reason, code } };
      };
      const fail = async (code: string, message: string): Promise<Prepared> => {
        await ctx.tx.update(toolInvocations).set({ status: "failed", error: { code, message }, endedAt: new Date() }).where(eq(toolInvocations.id, invocationId));
        await ctx.emit(exec.id, { type: "tool.failed", actor: "platform", stepId: req.stepId, toolInvocationId: invocationId, payload: { durationMs: 0, error: { code, message } } });
        if (isNameRejection("failed", code)) await this.runPrompts.incrementNameRejections(ctx.tx, exec.id);
        return { response: { status: "failed", invocationId, error: { code, message } } };
      };

      // Spec 003 (R17): a turn that writes a handoff note acts on nothing. Every call is denied, recorded and audited like any denial.
      if (exec.turnKind === "handoff") return deny("tools are not available while writing a handoff note", HANDOFF_NO_TOOLS);

      // 4. tool resolution: exists, enabled, assigned to the agent
      // Spec 004 (FR-047): what this run was offered, so a name slip gets a useful answer (runs that predate the record keep the old texts)
      const offeredRun = await this.runPrompts.findByExecution(ctx.tx, exec.id);
      const offeredKeys = offeredRun ? [...new Set([...offeredRun.toolKeysSent, ...offeredRun.toolsFound, ...offeredRun.aids])] : [];
      const findHint = offeredRun?.aids.includes("tools.find") ? " Call tools.find to look for more." : "";
      const closestText = (): string => {
        const c = closestTools(req.toolKey, offeredKeys);
        return c.length > 0 ? ` Closest tools you have: ${c.join(", ")}.` : "";
      };
      if (!tool) return deny(offeredRun ? `There is no tool "${req.toolKey}".${closestText()}${findHint}` : `unknown tool ${req.toolKey}`, "TOOL_UNKNOWN");
      if (!tool.enabled) return deny(`tool ${tool.key} is disabled`, "TOOL_DISABLED");
      const agent = (await ctx.tx.select({ deletedAt: agents.deletedAt, memoryMode: agents.memoryMode }).from(agents).where(eq(agents.id, exec.agentId)).limit(1))[0];
      // Spec 004 (R13): a platform aid is never assigned; the platform offers it per run. It skips the assignment check, not any other.
      const assigned = tool.platformAid
        ? ((await this.runPrompts.findByExecution(ctx.tx, exec.id))?.aids.includes(tool.key) ? true : undefined)
        : (await ctx.tx.select().from(agentToolAssignments).where(and(eq(agentToolAssignments.agentId, exec.agentId), eq(agentToolAssignments.toolId, tool.id))).limit(1))[0];
      if (!assigned || !agent) return deny(`tool ${tool.key} is not assigned to this agent`, "TOOL_NOT_ASSIGNED");
      if (tool.key.startsWith("memory.") && agent.memoryMode !== "persistent") return deny(`tool ${tool.key} requires persistent memory`, "TOOL_UNAVAILABLE");
      // Spec 004: a tool the run was not offered is refused with the closest ones it has (the check never widens: it only narrows)
      if (offeredRun && !offeredKeys.includes(tool.key)) return deny(`Tool "${tool.key}" is not available in this run.${closestText()}${findHint}`, "TOOL_NOT_OFFERED");

      // 5. input validation against the tool's JSON Schema
      const input = (req.input ?? {}) as Record<string, unknown>;
      const validate = this.validatorFor(tool);
      if (!validate(input)) {
        const msg = (validate.errors ?? []).map((e) => `${e.instancePath || "input"} ${e.message ?? "is invalid"}`).join("; ");
        return fail("INVALID_INPUT", this.redaction.redact(`${msg || "input does not match the tool schema"}. ${schemaHint(tool.inputSchema)}`));
      }

      // 6. resource resolution (resource-bound tools)
      let resourceId: string | null = null;
      if (tool.kind !== "global") {
        const resolved = await this.resolveResource(ctx, exec, tool, input);
        if ("failure" in resolved) {
          if (resolved.failure === "ambiguous") return fail("RESOURCE_AMBIGUOUS", resolved.message);
          if (resolved.failure === "unknown") return fail("RESOURCE_UNKNOWN", resolved.message);
          return deny(resolved.message, "RESOURCE_NOT_IN_SCOPE");
        }
        resourceId = resolved.resourceId;
        targetResourceId = resourceId;
        await ctx.tx.update(toolInvocations).set({ resourceId }).where(eq(toolInvocations.id, invocationId));
      }

      // 6b. Spec 003 (R7): a turn leases its exclusive resources lazily, all-or-nothing, at its first exclusive call
      // (a plain "hi" holds nothing). Busy → `held` / `resource_in_use`; the scheduler resumes it when a lease is freed.
      if (resourceId && (await this.mustWaitForLease(ctx, exec, resourceId))) {
        await ctx.tx.update(toolInvocations).set({ status: "held", decision: "held", decisionReason: "resource_in_use" }).where(eq(toolInvocations.id, invocationId));
        await ctx.emit(exec.id, { type: "tool.held", actor: "platform", stepId: req.stepId, toolInvocationId: invocationId, resourceId, payload: { reason: "resource_in_use" } });
        return { response: { status: "held", invocationId, reason: "resource_in_use", retryAfterMs: 1000 } };
      }

      // 7. authorize with CURRENT grants/policies (default deny)
      const decision = await this.authorizer.authorize({ execution: exec, tool, assigned: true, resourceId, input, db: ctx.tx });
      if (decision.kind === "deny") return deny(decision.reason, decision.code);
      // A call to an integration that is down fails at once (US9-AS3): waiting for a remote server would look like a hang.
      if (decision.kind === "hold" && tool.kind === "mcp" && decision.reason === "resource_unavailable") return fail("INTEGRATION_UNREACHABLE", "The integration is not reachable right now");
      if (decision.kind === "hold") {
        await ctx.tx.update(toolInvocations).set({ status: "held", decision: "held", decisionReason: decision.reason }).where(eq(toolInvocations.id, invocationId));
        await ctx.emit(exec.id, { type: "tool.held", actor: "platform", stepId: req.stepId, toolInvocationId: invocationId, payload: { reason: decision.reason } });
        return { response: { status: "held", invocationId, reason: decision.reason, retryAfterMs: 1000 } };
      }
      if (decision.kind === "require_approval") {
        return { response: await this.approvalFlow.request(ctx, { exec, invocationId, stepId: req.stepId, toolKey: tool.key, resourceId, input, paramsMasked: params, decision }) };
      }

      await ctx.tx
        .update(toolInvocations)
        .set({ status: "executing", decision: "allowed", startedAt: new Date(), ...(decision.grantId ? { grantId: decision.grantId } : {}) })
        .where(eq(toolInvocations.id, invocationId));
      await ctx.emit(exec.id, { type: "tool.authorized", actor: "platform", stepId: req.stepId, toolInvocationId: invocationId, payload: { decision: "allowed", ...(decision.grantId ? { grantId: decision.grantId } : {}) } });
      await this.auditAllowed(ctx, exec, tool, resourceId, decision.grantId ?? null, params);
      await ctx.emit(exec.id, { type: "tool.executing", actor: "platform", stepId: req.stepId, toolInvocationId: invocationId, payload: {} });
      if (resourceId) await ctx.emit(exec.id, { type: "resource.in_use", actor: "platform", resourceId, toolInvocationId: invocationId, payload: { resourceId, resourceType: tool.resourceType ?? "" } });
      await this.setActivity(ctx, exec, "executing");
      return { run: { invocationId, tool, input, resourceId, grantId: decision.grantId ?? null } };
    });
  }

  /**
   * Deferred leases (spec 003, R7). True when `exec` is a deferred-lease execution that needs an exclusive resource it does not
   * hold yet and could not get it. Otherwise it holds (or just acquired) every exclusive resource of its scope: acquisition is
   * all-or-nothing in id order, so two turns needing desktops A+B can never deadlock. Tasks (`upfront`) hold theirs from admission.
   */
  private async mustWaitForLease(ctx: TxContext, exec: ExecutionRow, resourceId: string): Promise<boolean> {
    if (exec.leaseMode !== "deferred") return false;
    const resource = (await ctx.tx.select({ exclusive: resources.exclusive }).from(resources).where(eq(resources.id, resourceId)).limit(1))[0];
    if (!resource?.exclusive) return false;
    const mine = (await ctx.tx.select({ id: resourceLeases.id }).from(resourceLeases).where(and(eq(resourceLeases.executionId, exec.id), eq(resourceLeases.resourceId, resourceId), isNull(resourceLeases.releasedAt))).limit(1))[0];
    if (mine) return false;
    const got = await this.leases.tryAcquire(ctx, exec.id, exec.resourceScope);
    return !got.ok;
  }

  /** FR-038: every authorized operation on a resource leaves a persisted, redacted audit record (same transaction). */
  private async auditAllowed(ctx: TxContext, exec: ExecutionRow, tool: ToolRow, resourceId: string | null, grantId: string | null, params: unknown): Promise<void> {
    if (tool.kind === "global") return; // global tools touch no resource; their calls are in the execution timeline
    await this.audit.record(
      {
        actorKind: "agent", actorId: exec.agentId, action: "operation.allowed", targetKind: "tool", targetId: tool.id, executionId: exec.id, outcome: "success",
        details: { toolKey: tool.key, ...(tool.capabilityKey ? { capabilityKey: tool.capabilityKey } : {}), ...(resourceId ? { resourceId } : {}), ...(grantId ? { grantId } : {}), params },
      },
      ctx.tx,
    );
  }

  private async auditDenied(ctx: TxContext, exec: ExecutionRow, tool: ToolRow, resourceId: string | null, reason: string, code: string, params: unknown): Promise<void> {
    await this.audit.record(
      {
        actorKind: "agent", actorId: exec.agentId, action: "operation.denied", targetKind: "tool", targetId: tool.id, executionId: exec.id, outcome: "denied",
        details: { toolKey: tool.key, reason, code, ...(tool.capabilityKey ? { capabilityKey: tool.capabilityKey } : {}), ...(resourceId ? { resourceId } : {}), params },
      },
      ctx.tx,
    );
  }

  private async setActivity(ctx: TxContext, exec: ExecutionRow, activity: ExecutionRow["activity"]): Promise<void> {
    // while the execution waits for an approval, a sibling call must not overwrite that visible state
    if (exec.activity === activity || exec.state !== "running") return;
    await ctx.tx.update(executions).set({ activity }).where(eq(executions.id, exec.id));
    await ctx.emit(exec.id, { type: "execution.activity_changed", actor: "platform", payload: { activity } });
    exec.activity = activity;
  }

  private validatorFor(tool: ToolRow): ValidateFunction {
    const key = `${tool.id}:${JSON.stringify(tool.inputSchema)}`;
    let v = this.validators.get(key);
    if (!v) {
      try {
        // an MCP server's schema is untrusted and may name a meta-schema Ajv does not know: drop the declaration, keep the rules
        const schema: Record<string, unknown> = { ...tool.inputSchema };
        delete schema["$schema"];
        delete schema["$id"];
        v = this.ajv.compile(schema);
      } catch {
        v = this.ajv.compile({ type: "object" }); // the server validates its own input; the platform still guarantees an object
      }
      this.validators.set(key, v);
    }
    return v;
  }

  /**
   * A `held` call is re-authorized with CURRENT state when the runner replays it (after the user hands control back or
   * the resource returns): still held → `held` again; allowed → execute; denied → `denied`.
   */
  /** Compares the replayed input with the stored (masked, redacted) parameters of the original request. */
  private async sameInput(inv: InvocationRow, tool: ToolRow, input: Record<string, unknown>): Promise<boolean> {
    const mine = this.redaction.redactJson(maskPointers(input, tool.sensitiveParams));
    let stored: unknown = inv.params;
    if (inv.paramsBlobId) {
      try {
        stored = JSON.parse((await this.blobs.get(inv.paramsBlobId)).data.toString("utf8")) as unknown;
      } catch {
        return false;
      }
    }
    return JSON.stringify(canonical(mine)) === JSON.stringify(canonical(stored));
  }

  private async resumeHeld(execRow: ExecutionRow, inv: InvocationRow, req: ToolCallRequest): Promise<ToolCallResponse> {
    const step = await this.events.run(async (ctx): Promise<{ response?: ToolCallResponse; run?: NonNullable<Prepared["run"]> }> => {
      const exec = (await ctx.tx.select().from(executions).where(eq(executions.id, execRow.id)).for("no key update").limit(1))[0];
      const tool = (await ctx.tx.select().from(tools).where(eq(tools.key, inv.toolKey)).limit(1))[0];
      const current = (await ctx.tx.select().from(toolInvocations).where(eq(toolInvocations.id, inv.id)).for("update").limit(1))[0];
      if (!exec || !tool || current?.status !== "held") return { response: current ? await this.respond(current) : { status: "failed", invocationId: inv.id, error: { code: "NOT_FOUND", message: "Tool call not found" } } };
      const stop = async (status: "failed" | "denied" | "cancelled", code: string, message: string): Promise<{ response: ToolCallResponse }> => {
        await ctx.tx.update(toolInvocations).set({ status: status === "failed" ? "failed" : status === "cancelled" ? "cancelled" : "denied", ...(status === "failed" ? { error: { code, message } } : { decision: "denied", decisionReason: message }), endedAt: new Date() }).where(eq(toolInvocations.id, inv.id));
        if (status === "failed") await ctx.emit(exec.id, { type: "tool.failed", actor: "platform", toolInvocationId: inv.id, payload: { durationMs: 0, error: { code, message } } });
        if (status === "denied") {
          await ctx.emit(exec.id, { type: "tool.denied", actor: "platform", toolInvocationId: inv.id, ...(current.resourceId ? { resourceId: current.resourceId } : {}), payload: { reason: message, code } });
          await this.auditDenied(ctx, exec, tool, current.resourceId, message, code, current.params);
        }
        return { response: status === "failed" ? { status: "failed", invocationId: inv.id, error: { code, message } } : status === "denied" ? { status: "denied", invocationId: inv.id, reason: message } : { status: "cancelled", invocationId: inv.id } };
      };
      // The same gates as `prepare`, re-run on every replay: nothing about the original decision is trusted.
      if (exec.state !== "running") return { response: { status: "failed", invocationId: inv.id, error: { code: "INVALID_TRANSITION", message: `Execution is ${exec.state}` } } };
      if (exec.cancelRequestedAt) return stop("cancelled", "CANCELLED", "cancelled");
      const hit = evaluateLimits({ limits: exec.limits, stepsCompleted: exec.stepCount, startedAt: exec.startedAt ?? exec.createdAt, now: new Date(), spendUsd: exec.usage.estCostUsd ?? 0 });
      if (hit && hit.limit !== "max_steps") return stop("failed", "LIMIT_REACHED", `Limit reached: ${hit.limit}`);
      const assigned = tool.platformAid
        ? (await this.runPrompts.findByExecution(ctx.tx, exec.id))?.aids.includes(tool.key)
        : (await ctx.tx.select().from(agentToolAssignments).where(and(eq(agentToolAssignments.agentId, exec.agentId), eq(agentToolAssignments.toolId, tool.id))).limit(1))[0];
      if (!tool.enabled || !assigned) return stop("denied", "TOOL_NOT_ASSIGNED", `tool ${tool.key} is not available to this agent`);
      const input = (req.input ?? {}) as Record<string, unknown>;
      const validate = this.validatorFor(tool);
      if (!validate(input)) return stop("failed", "INVALID_INPUT", "input does not match the tool schema");
      // A held call may only resume with the input it was first requested with (what was authorized is what runs).
      if (!(await this.sameInput(current, tool, input))) return stop("denied", "INPUT_CHANGED", "the replayed call does not match the original request");
      if (current.resourceId && (await this.mustWaitForLease(ctx, exec, current.resourceId))) {
        return { response: { status: "held", invocationId: inv.id, reason: "resource_in_use", retryAfterMs: 1000 } };
      }
      const decision = await this.authorizer.authorize({ execution: exec, tool, assigned: true, resourceId: current.resourceId, input, db: ctx.tx });
      if (decision.kind === "hold") return { response: { status: "held", invocationId: inv.id, reason: decision.reason, retryAfterMs: 1000 } };
      if (decision.kind === "deny") {
        await ctx.tx.update(toolInvocations).set({ status: "denied", decision: "denied", decisionReason: decision.reason, endedAt: new Date() }).where(eq(toolInvocations.id, inv.id));
        await ctx.emit(exec.id, { type: "tool.denied", actor: "platform", toolInvocationId: inv.id, ...(current.resourceId ? { resourceId: current.resourceId } : {}), payload: { reason: decision.reason, code: decision.code } });
        await this.auditDenied(ctx, exec, tool, current.resourceId, decision.reason, decision.code, current.params);
        return { response: { status: "denied", invocationId: inv.id, reason: decision.reason } };
      }
      if (decision.kind === "require_approval") {
        // A held call that now needs approval goes through the same approval flow as a fresh call.
        await ctx.tx.update(toolInvocations).set({ status: "requested" }).where(eq(toolInvocations.id, inv.id));
        return { response: await this.approvalFlow.request(ctx, { exec, invocationId: inv.id, stepId: inv.stepId, toolKey: tool.key, resourceId: current.resourceId, input, paramsMasked: current.params, decision }) };
      }
      await ctx.tx.update(toolInvocations).set({ status: "executing", decision: "allowed", startedAt: new Date(), ...(decision.grantId ? { grantId: decision.grantId } : {}) }).where(eq(toolInvocations.id, inv.id));
      await ctx.emit(exec.id, { type: "tool.authorized", actor: "platform", toolInvocationId: inv.id, payload: { decision: "allowed", ...(decision.grantId ? { grantId: decision.grantId } : {}) } });
      await this.auditAllowed(ctx, exec, tool, current.resourceId, decision.grantId ?? null, current.params);
      await ctx.emit(exec.id, { type: "tool.executing", actor: "platform", toolInvocationId: inv.id, payload: {} });
      if (current.resourceId) await ctx.emit(exec.id, { type: "resource.in_use", actor: "platform", resourceId: current.resourceId, toolInvocationId: inv.id, payload: { resourceId: current.resourceId, resourceType: tool.resourceType ?? "" } });
      await this.setActivity(ctx, exec, "executing");
      return { run: { invocationId: inv.id, tool, input, resourceId: current.resourceId, grantId: decision.grantId ?? null } };
    });
    if (step.response) return step.response;
    if (!step.run) throw new Error("gateway invariant: held resume produced nothing");
    return this.execute(execRow, step.run.invocationId, step.run.tool, step.run.input, step.run.resourceId, step.run.grantId);
  }

  /** Step 6: resource-bound tools name a target `resourceId`, or use the single in-scope resource of their type. */
  private async resolveResource(ctx: TxContext, exec: ExecutionRow, tool: ToolRow, input: Record<string, unknown>): Promise<{ resourceId: string } | { failure: "ambiguous" | "scope" | "unknown"; message: string }> {
    if (tool.kind === "mcp") {
      // An integration tool has exactly one target: its own integration's resource. The authority is the agent's TOOL grant
      // (checked by authorize), not the execution's resource scope, and the agent cannot name another resource.
      const own = tool.integrationId
        ? (await ctx.tx.select({ id: resources.id }).from(resources).where(and(eq(resources.originKind, "integration"), eq(resources.originId, tool.integrationId), eq(resources.ownerId, exec.ownerId), isNull(resources.deletedAt))).limit(1))[0]
        : undefined;
      return own ? { resourceId: own.id } : { failure: "scope", message: "the integration of this tool is no longer available" };
    }
    const candidates = await ctx.tx.select().from(resources).where(and(eq(resources.ownerId, exec.ownerId), eq(resources.type, tool.resourceType ?? "")));
    const live = candidates.filter((r) => r.deletedAt === null && exec.resourceScope.includes(r.id));
    const named = typeof input["resourceId"] === "string" ? input["resourceId"] : undefined;
    if (named !== undefined) {
      const hit = live.find((r) => r.id === named);
      return hit ? { resourceId: hit.id } : { failure: "scope", message: "the named resource is not in this execution's scope" };
    }
    const label = describeResourceType(tool.resourceType ?? "").label;
    // the names offered in an error are ONLY the in-scope ones of this tool's type (FR-046): a resource outside the grants is never confirmed
    const names = quotedNames(live.map((r) => r.name));
    // spec 004 (R7): the model names the resource as the owner does; case-insensitive after trim
    const byName = typeof input["resource"] === "string" ? input["resource"].trim().toLowerCase() : undefined;
    if (byName !== undefined && byName !== "") {
      if (live.length === 0) return { failure: "scope", message: `no in-scope ${tool.resourceType ?? "resource"} is available to this execution` };
      const hits = live.filter((r) => r.name.trim().toLowerCase() === byName);
      if (hits.length === 1 && hits[0]) return { resourceId: hits[0].id };
      if (hits.length > 1) return { failure: "ambiguous", message: `Several ${label}s are available: ${names}. Pass one of these names in "resource".` };
      return { failure: "unknown", message: `No ${label} named "${(input["resource"] as string).trim().slice(0, 80)}". You can use: ${names}.` };
    }
    if (live.length === 1 && live[0]) return { resourceId: live[0].id };
    if (live.length === 0) return { failure: "scope", message: `no in-scope ${tool.resourceType ?? "resource"} is available to this execution` };
    return { failure: "ambiguous", message: `Several ${label}s are available: ${names}. Pass one of these names in "resource".` };
  }

  /**
   * Runs an operation whose approval was granted (T189). Same step 8–9 path as a directly allowed call: the caller
   * (`ContinuationService`) already re-authorized with CURRENT state and moved the invocation to `executing`.
   */
  executeApproved(execution: ExecutionRow, invocationId: string, tool: ToolRow, input: Record<string, unknown>, resourceId: string | null, grantId: string | null): Promise<ToolCallResponse> {
    return this.execute(execution, invocationId, tool, input, resourceId, grantId);
  }

  // ---- step 8–9: execute and confirm ----------------------------------------------------------------------

  private async execute(execution: ExecutionRow, invocationId: string, tool: ToolRow, input: Record<string, unknown>, resourceId: string | null, grantId: string | null): Promise<ToolCallResponse> {
    if (tool.kind === "resource" || tool.kind === "mcp") return this.executeResource(execution, invocationId, tool, input, resourceId, grantId);
    const executionId = execution.id;
    const started = Date.now();
    let addedTools: readonly ToolManifestEntry[] | undefined;
    const exec = tool.platformAid
      ? async (i: Record<string, unknown>): Promise<string> => {
          const r = await requirePlatformAid(tool.key)(i, { executionId, agentId: execution.agentId, ownerId: execution.ownerId });
          addedTools = r.addedTools;
          return r.text;
        }
      : tool.key.startsWith("memory.")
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
        if (isNameRejection("failed", err.code)) await this.runPrompts.incrementNameRejections(ctx.tx, executionId); // spec 004 (R19)
      });
      return { status: "failed", invocationId, error: { code: err.code, message } };
    }

    // Output is untrusted data: redact, cap what the model sees (32 KB) and keep up to 10 MB aside.
    let full = this.redaction.redact(text);
    if (Buffer.byteLength(full) > FULL_OUTPUT_LIMIT) full = full.slice(0, FULL_OUTPUT_LIMIT);
    const shaped = await this.shapeOutput(executionId, invocationId, tool.key, full);
    const { truncated, forModel } = shaped;
    const content: ToolResultContent = [{ type: "text", text: forModel }];
    const blob = shaped.blobId ? { id: shaped.blobId } : undefined;

    await this.events.run(async (ctx) => {
      await ctx.tx
        .update(toolInvocations)
        .set({ status: "succeeded", resultSummary: content, truncated, resultBlobId: blob?.id ?? null, outputRef: shaped.outputRef, endedAt: new Date() })
        .where(eq(toolInvocations.id, invocationId));
      await ctx.emit(executionId, {
        type: "tool.succeeded",
        actor: "platform",
        toolInvocationId: invocationId,
        payload: { durationMs, resultSummary: forModel.slice(0, 2000), truncated },
      });
    });
    return { status: "succeeded", invocationId, result: { content }, truncated, ...(addedTools && addedTools.length > 0 ? { addedTools: [...addedTools] } : {}) };
  }

  /**
   * What the model sees of a text result (spec 004, FR-055/056). A run with a recorded prompt gets an excerpt of at most its `excerptChars`
   * (head + marker + tail) and a ref to read the rest with `output.read`; the full redacted text is kept in a blob. A run without one
   * keeps the 32 KB rule. Platform aids (`tools.find`, `resources.list`, `output.read`) are bounded by their own contracts and are never excerpted.
   */
  private async shapeOutput(executionId: string, invocationId: string, toolKey: string, full: string): Promise<{ forModel: string; truncated: boolean; blobId: string | null; outputRef: string | null }> {
    const run = (RUN_AIDS as readonly string[]).includes(toolKey) ? undefined : await this.runPrompts.findByExecution(this.db, executionId);
    if (run && full.length > run.excerptChars) {
      const ref = outputRef(invocationId);
      const blob = await this.blobs.put({ kind: "tool_output", contentType: "text/plain; charset=utf-8", data: Buffer.from(full) });
      return { forModel: excerpt(full, run.excerptChars, ref).text, truncated: true, blobId: blob.id, outputRef: ref };
    }
    const over = Buffer.byteLength(full) > MODEL_OUTPUT_LIMIT;
    if (!over) return { forModel: full, truncated: false, blobId: null, outputRef: null };
    const blob = await this.blobs.put({ kind: "tool_output", contentType: "text/plain; charset=utf-8", data: Buffer.from(full) });
    return { forModel: `${Buffer.from(full).subarray(0, MODEL_OUTPUT_LIMIT).toString("utf8")}${TRUNCATION_MARKER}`, truncated: true, blobId: blob.id, outputRef: null };
  }

  // ---- resource tools (T151) -------------------------------------------------------------------------------

  /** Whether the agent has the tool assigned (the same assignment the gateway checks before running it). */
  private async hasTool(agentId: string, toolKey: string): Promise<boolean> {
    const rows = await this.db.select({ id: agentToolAssignments.toolId }).from(agentToolAssignments).innerJoin(tools, eq(tools.id, agentToolAssignments.toolId)).where(and(eq(agentToolAssignments.agentId, agentId), eq(tools.key, toolKey))).limit(1);
    return rows.length > 0;
  }

  private async executeResource(execution: ExecutionRow, invocationId: string, tool: ToolRow, input: Record<string, unknown>, resourceId: string | null, grantId: string | null): Promise<ToolCallResponse> {
    const executionId = execution.id;
    const started = Date.now();
    const adapter = this.adapters.forTool(tool.key);
    const row = resourceId ? (await this.db.select().from(resources).where(eq(resources.id, resourceId)).limit(1))[0] : undefined;
    let outcome: OperationResult;
    let record: ResourceRecord | undefined;
    if (!adapter || !row || !tool.capabilityKey) {
      outcome = adapterFail("TOOL_UNAVAILABLE", `No adapter is registered for ${tool.key}`);
    } else {
      record = { id: row.id, type: row.type as ResourceType, name: row.name, ownerId: row.ownerId, environmentId: row.originKind === "environment" || row.originKind === "manual" ? row.originId : null, config: row.config };
      const grant = grantId ? (await this.db.select({ restrictions: permissionGrants.restrictions, capabilities: permissionGrants.capabilities, revokedAt: permissionGrants.revokedAt }).from(permissionGrants).where(eq(permissionGrants.id, grantId)).limit(1))[0] : undefined;
      // The grant was active when authorize() ran. If it is gone or revoked now, the call must not run with the restrictions dropped ({}):
      // that would be a call with LESS than the owner allowed. Fail closed (SC-007).
      if (grantId && (!grant || grant.revokedAt !== null)) {
        outcome = adapterFail("CAPABILITY_REVOKED", "The permission for this action was revoked before it ran");
      } else {
        const mayShowScreen = tool.key.startsWith("desktop.") && (grant?.capabilities.includes("desktop.view") ?? false) && (await this.hasTool(execution.agentId, "desktop.screenshot"));
        const timeoutMs = RESOURCE_OP_TIMEOUT_MS;
        // The platform aborts this call when the environment behind the resource stops, dies or is deleted (T204).
        const flight = this.inFlight.begin(invocationId, row.id);
        const timer = setTimeout(() => { flight.controller.abort(); }, timeoutMs);
        timer.unref();
        try {
          outcome = await adapter.execute(this.adapterCtx, {
            invocationId, executionId, agentId: execution.agentId, resource: record, toolKey: tool.key, capabilityKey: tool.capabilityKey as CapabilityKey, input,
            restrictions: grant?.restrictions ?? {}, mayShowScreen, deadline: new Date(started + timeoutMs), signal: flight.controller.signal,
          });
        } catch (e) {
          outcome = adapterFail("TOOL_ERROR", e instanceof Error ? e.message : "The tool failed unexpectedly");
        } finally {
          clearTimeout(timer);
        }
        const lost = flight.end();
        // An operation the platform cut short reports WHY, whatever low-level error the aborted call produced.
        if (lost !== undefined && !outcome.ok) outcome = adapterFail("RESOURCE_UNAVAILABLE", lost, true);
      }
    }
    const durationMs = Date.now() - started;

    if (!outcome.ok) {
      const message = this.redaction.redact(outcome.error.message);
      const code = outcome.error.code;
      await this.events.run(async (ctx) => {
        await ctx.tx.update(toolInvocations).set({ status: "failed", error: { code, message }, endedAt: new Date() }).where(eq(toolInvocations.id, invocationId));
        await ctx.emit(executionId, { type: "tool.failed", actor: "platform", toolInvocationId: invocationId, ...(resourceId ? { resourceId } : {}), payload: { durationMs, error: { code, message } } });
        if (isNameRejection("failed", code)) await this.runPrompts.incrementNameRejections(ctx.tx, executionId); // spec 004 (R19)
        // FR-038 / SC-006: an adapter that REJECTS an operation for security reasons (path outside the folder, link escape,
        // command or directory not allowed, capability revoked, read-only) leaves an audit record just like a gateway denial.
        if (isSecurityRejection(code)) {
          const params = this.redaction.redactJson(maskPointers(input, tool.sensitiveParams));
          await this.audit.record(
            {
              actorKind: "agent", actorId: execution.agentId, action: "operation.denied", targetKind: "tool", targetId: tool.id, executionId, outcome: "denied",
              details: { toolKey: tool.key, reason: message, code, ...(tool.capabilityKey ? { capabilityKey: tool.capabilityKey } : {}), ...(resourceId ? { resourceId } : {}), params },
            },
            ctx.tx,
          );
        }
      });
      return { status: "failed", invocationId, error: { code, message } };
    }

    // Adapter output is untrusted: redact text, cap what the model sees, keep the rest aside.
    const fullText = this.redaction.redact(outcome.content.filter((c) => c.type === "text").map((c) => c.text).join("\n"));
    const clipped = Buffer.byteLength(fullText) > FULL_OUTPUT_LIMIT ? fullText.slice(0, FULL_OUTPUT_LIMIT) : fullText;
    const shaped = await this.shapeOutput(executionId, invocationId, tool.key, clipped);
    const truncated = outcome.truncated || shaped.truncated;
    const forModel = shaped.forModel;
    const content: ToolResultContent = [...(forModel.length > 0 ? [{ type: "text" as const, text: forModel }] : []), ...outcome.content.filter((c) => c.type === "image")];
    const blob = shaped.blobId ? { id: shaped.blobId } : undefined;

    // Images of the turn: the ones the result already carries are stored as they are; only a visual tool whose result had
    // no image gets an after-action photo (FR-047). A failed capture never fails the action that already happened.
    const shots: Array<{ id: string; blobId: string; width: number; height: number; deleteAfter: Date; source: CaptureSource }> = [];
    let captureError: string | undefined;
    const resultImages = outcome.content.filter((c) => c.type === "image");
    const retentionDeleteAfter = async (): Promise<Date> => {
      const days = (await this.db.select({ d: userSettings.retentionVisualDays }).from(userSettings).where(eq(userSettings.ownerId, execution.ownerId)).limit(1))[0]?.d ?? 30;
      return new Date(Date.now() + days * 86_400_000);
    };
    if (resultImages.length > 0) {
      try {
        const deleteAfter = await retentionDeleteAfter();
        for (const img of resultImages) {
          const data = Buffer.from(img.dataBase64, "base64");
          const size = imageSize(img.mediaType, data);
          if (!size) throw new Error(`The ${img.mediaType} result image has an unreadable header`);
          const b = await this.blobs.put({ kind: "visual_capture", contentType: img.mediaType, data, deleteAfter });
          shots.push({ id: uuidv7(), blobId: b.id, width: size.width, height: size.height, deleteAfter, source: captureSourceFor(tool) });
        }
      } catch (e) {
        captureError = e instanceof Error ? e.message : "The image could not be stored";
        this.logger.warn(`capture failed: ${this.redaction.redact(captureError)} (execution ${executionId}, invocation ${invocationId}, tool ${tool.key})`);
      }
    } else if (tool.producesVisual && adapter?.capture && record) {
      try {
        const img = await adapter.capture(this.adapterCtx, record);
        const deleteAfter = await retentionDeleteAfter();
        const b = await this.blobs.put({ kind: "visual_capture", contentType: img.contentType, data: img.data, deleteAfter });
        shots.push({ id: uuidv7(), blobId: b.id, width: img.width, height: img.height, deleteAfter, source: "screenshot" });
      } catch (e) {
        captureError = e instanceof Error ? e.message : "The capture failed";
        this.logger.warn(`capture failed: ${this.redaction.redact(captureError)} (execution ${executionId}, invocation ${invocationId}, tool ${tool.key})`);
      }
    }

    await this.events.run(async (ctx) => {
      await ctx.tx.update(toolInvocations).set({ status: "succeeded", resultSummary: content, truncated, resultBlobId: blob?.id ?? null, outputRef: shaped.outputRef, endedAt: new Date() }).where(eq(toolInvocations.id, invocationId));
      for (const a of outcome.inputActivity ?? []) {
        if (resourceId) await ctx.emit(executionId, { type: "input.activity", actor: "platform", toolInvocationId: invocationId, resourceId, payload: { resourceId, kind: a.kind, ...(a.x !== undefined ? { x: a.x } : {}), ...(a.y !== undefined ? { y: a.y } : {}), ...(a.keys ? { keys: [...a.keys] } : {}), ...(a.textMasked ? { textMasked: a.textMasked } : {}) } });
      }
      await ctx.emit(executionId, { type: "tool.succeeded", actor: "platform", toolInvocationId: invocationId, ...(resourceId ? { resourceId } : {}), payload: { durationMs, resultSummary: forModel.slice(0, 2000), truncated } });
      if (captureError !== undefined) await ctx.emit(executionId, { type: "capture.failed", actor: "platform", toolInvocationId: invocationId, ...(resourceId ? { resourceId } : {}), payload: { toolInvocationId: invocationId, ...(resourceId ? { resourceId } : {}), error: this.redaction.redact(captureError).slice(0, 500) } });
      for (const shot of shots) {
        await ctx.tx.insert(visualCaptures).values({ id: shot.id, executionId, resourceId, toolInvocationId: invocationId, phase: "after_action", source: shot.source, blobId: shot.blobId, width: shot.width, height: shot.height, deleteAfter: shot.deleteAfter });
        const ev = await ctx.emit(executionId, { type: "visual.captured", actor: "platform", toolInvocationId: invocationId, ...(resourceId ? { resourceId } : {}), visualCaptureId: shot.id, payload: { visualCaptureId: shot.id, ...(resourceId ? { resourceId } : {}), toolInvocationId: invocationId, width: shot.width, height: shot.height } });
        await ctx.tx.update(visualCaptures).set({ eventId: String(ev.id) }).where(eq(visualCaptures.id, shot.id));
      }
    });
    return { status: "succeeded", invocationId, result: { content }, truncated };
  }
}
