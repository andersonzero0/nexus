import { Inject, Injectable } from "@nestjs/common";
import type {
  Activity,
  ClaimBundle,
  ClaimRequest,
  ExecutionError,
  ExecutionState,
  FinishRequest,
  HeartbeatResponse,
  RetryReport,
  RuntimeEvent,
  StepCompletion,
  StepCompletionResponse,
  StepStartRequest,
  ToolManifestEntry,
  TranscriptAppend,
  TranscriptEntry,
} from "@nexus/contracts";
import { ModelSettingsSchema } from "@nexus/contracts";
import { estimateCostUsd, evaluateLimits, renderCard, isTerminal, remainingLimits, transition, uuidv7 } from "@nexus/domain";
import { randomBytes } from "node:crypto";
import { and, asc, count, desc, eq, inArray, isNull, lt } from "drizzle-orm";
import { NexusError, fromDomain, notFound } from "../../common/errors.js";
import { BLOB_STORE, type BlobStore } from "../../infra/blob/blob-store.js";
import { DATABASE, type Database, type Tx } from "../../infra/db/client.js";
import { agents, approvalRequests, conversationMessages, conversations, environments, executionSteps, executions, permissionGrants, resources, toolInvocations, transcriptEntries, userSettings } from "../../infra/db/schema/index.js";
import { RedactionService } from "../../infra/redaction/redaction.module.js";
import { ToolResolutionService } from "../agents/tool-resolution.service.js";
import { LeasesService } from "../leases/leases.service.js";
import { ModelCatalogService } from "../providers/model-catalog.service.js";
import { ProvidersService } from "../providers/providers.service.js";
import { PromptAssemblyService } from "../prompt/prompt-assembly.service.js";
import { DispatcherService } from "./dispatcher.service.js";
import { EventWriterService, type TxContext } from "./event-writer.service.js";
import { mintExecutionToken, tokenMatches } from "./execution-token.js";
import type { ExecutionRow } from "./execution-mapper.js";

export const LEASE_TTL_S = 15;

/** The seed entry of a conversation started from a handoff note (spec 003, FR-027): written by the agent, reviewed by the owner. */
export const HANDOFF_SEED_PREFIX = "Handoff note from the previous conversation (written by you, reviewed by the owner):";
type Actor = "user" | "platform" | "runtime" | "agent";

/**
 * Registered by feature modules that must react to an execution ending, in the SAME transaction as the terminal state
 * (spec 003: the conversation hook seals the transcript, updates the meter and hands pending messages to the next turn). The
 * execution row is already locked by the caller. A hook that throws rolls the whole terminal transition back. Executions
 * never import those modules: they fill this registry (dependency-cruiser `agents-executions-no-conversations`).
 */
export type TerminalHook = (ctx: TxContext, row: ExecutionRow) => Promise<void>;

export interface StepCompletedInfo {
  readonly usage: StepCompletion["usage"];
  readonly modelIdUsed: string;
  readonly promptChars: number | undefined;
  readonly costUsd: number | null;
}
/** Same idea, run inside `completeStep` after the step's usage is stored (spec 003: the context meter). */
export type StepCompletedHook = (ctx: TxContext, row: ExecutionRow, info: StepCompletedInfo) => Promise<void>;

const DEFAULT_ACTIVITY: Record<ExecutionState, Activity> = {
  queued: "idle",
  initializing: "idle",
  running: "thinking",
  waiting_for_approval: "waiting_for_approval",
  paused: "idle",
  completed: "finished",
  failed: "finished",
  cancelled: "finished",
  interrupted: "finished",
};

export interface StateChange {
  readonly to: ExecutionState;
  readonly actor: Actor;
  readonly reason?: string;
  readonly activity?: Activity;
  readonly result?: string;
  readonly error?: ExecutionError;
}

/**
 * Owns every execution state change and every runtime-facing operation (T101). Each public method is one
 * transaction: the row is locked, the domain state machine validates the move, and the matching events are written
 * in the same transaction (Principle VI).
 */
@Injectable()
export class LifecycleService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(EventWriterService) private readonly events: EventWriterService,
    @Inject(ProvidersService) private readonly providers: ProvidersService,
    @Inject(ModelCatalogService) private readonly catalog: ModelCatalogService,
    @Inject(ToolResolutionService) private readonly toolResolution: ToolResolutionService,
    @Inject(RedactionService) private readonly redaction: RedactionService,
    @Inject(BLOB_STORE) private readonly blobs: BlobStore,
    @Inject(LeasesService) private readonly leases: LeasesService,
    @Inject(DispatcherService) private readonly dispatcher: DispatcherService,
    @Inject(PromptAssemblyService) private readonly promptAssembly: PromptAssemblyService,
  ) {}

  private readonly releasedListeners = new Set<() => void>();
  private readonly terminalHooks: TerminalHook[] = [];
  private readonly stepCompletedHooks: StepCompletedHook[] = [];

  /** Runs `hook` inside the terminal-state transaction of every execution (after the existing end-of-run cleanup). */
  registerTerminalHook(hook: TerminalHook): void {
    this.terminalHooks.push(hook);
  }

  /** Runs `hook` inside `completeStep` after the step's usage and cost are stored. */
  registerStepCompletedHook(hook: StepCompletedHook): void {
    this.stepCompletedHooks.push(hook);
  }
  /** Set by the approvals module so a request cancelled by an ending execution reaches the `approvals` topic. */
  approvalDecided: ((approvalId: string) => void) | undefined;

  /** Called (after commit) whenever an execution's end freed exclusive resources, so waiters can be promoted. */
  onLeasesReleased(listener: () => void): void {
    this.releasedListeners.add(listener);
  }

  // ---- primitives -------------------------------------------------------------------------------------------

  async lock(tx: Tx, id: string): Promise<ExecutionRow> {
    // NO KEY UPDATE, not UPDATE: a transaction that holds the conversation row and updates it twice makes Postgres take FOR KEY SHARE on the
    // active turn's execution row (foreign-key check on `active_turn_id`); FOR UPDATE here would deadlock with it (spec 003, R6).
    const row = (await tx.select().from(executions).where(eq(executions.id, id)).for("no key update").limit(1))[0];
    if (!row) throw notFound("Execution");
    return row;
  }

  /** Validates, persists and announces a state change. Terminal states revoke the execution token and runner lease. */
  async applyState(ctx: TxContext, row: ExecutionRow, change: StateChange): Promise<ExecutionRow> {
    let rec;
    try {
      rec = transition(row.state as ExecutionState, change.to, change.reason);
    } catch (e) {
      throw e instanceof Error && e.name === "DomainError" ? fromDomain(e as never) : e;
    }
    const now = new Date();
    const terminal = isTerminal(change.to);
    const activity = change.activity ?? DEFAULT_ACTIVITY[change.to];
    const set: Partial<typeof executions.$inferInsert> = {
      state: change.to,
      stateReason: change.reason ?? null,
      activity,
    };
    if (row.startedAt === null && change.to !== "queued" && change.to !== "cancelled") set.startedAt = now;
    if (terminal) {
      set.endedAt = now;
      set.executionTokenHash = null;
      set.runnerLeaseExpiresAt = null;
      if (change.result !== undefined) set.result = this.redaction.redact(change.result);
      if (change.error) set.error = this.redaction.redactJson(change.error);
    }
    const [updated] = await ctx.tx.update(executions).set(set).where(eq(executions.id, row.id)).returning();
    await ctx.emit(row.id, {
      type: "execution.state_changed",
      actor: change.actor,
      payload: { from: rec.from, to: rec.to, ...(rec.reason ? { reason: rec.reason } : {}), activity },
    });
    if (terminal) await this.onTerminal(ctx, updated as ExecutionRow);
    return updated as ExecutionRow;
  }

  private async onTerminal(ctx: TxContext, row: ExecutionRow): Promise<void> {
    // Calls that never completed must not stay "open" in history.
    await ctx.tx
      .update(toolInvocations)
      .set({ status: "cancelled", endedAt: new Date() })
      .where(and(eq(toolInvocations.executionId, row.id), inArray(toolInvocations.status, ["requested", "held", "awaiting_approval"])));
    // A decision nobody can act on any more: its request is cancelled and the sealed input is wiped (T190).
    const cancelled = await ctx.tx
      .update(approvalRequests)
      .set({ status: "cancelled", decidedAt: new Date(), outcome: "not_executed", inputCiphertext: null, inputKeyVersion: null })
      .where(and(eq(approvalRequests.executionId, row.id), eq(approvalRequests.status, "pending")))
      .returning({ id: approvalRequests.id });
    for (const a of cancelled) {
      await ctx.emit(row.id, { type: "approval.decided", actor: "platform", approvalRequestId: a.id, payload: { approvalRequestId: a.id, decision: "cancelled", note: "the execution ended" } });
      ctx.afterCommit(() => { this.approvalDecided?.(a.id); });
    }
    await ctx.tx.update(executionSteps).set({ status: row.state === "completed" ? "completed" : "cancelled", endedAt: new Date() }).where(and(eq(executionSteps.executionId, row.id), eq(executionSteps.status, "running")));
    // Released only AFTER commit: events still to be written in this transaction (`execution.error`, `execution.result`)
    // must be redacted with the provider key, which is unregistered the moment it is released (SC-011).
    ctx.afterCommit(() => {
      this.providers.releaseExecutionSecrets(row.id);
    });
    // Exclusive leases are held through approval/pause and released only here, on any terminal state (data-model).
    const freed = await this.leases.release(ctx, row.id);
    if (freed.length > 0) {
      ctx.afterCommit(() => {
        for (const l of this.releasedListeners) l();
      });
    }
    for (const hook of this.terminalHooks) await hook(ctx, row);
  }

  async setActivity(ctx: TxContext, row: ExecutionRow, activity: Activity, actor: Actor): Promise<ExecutionRow> {
    if (row.activity === activity) return row;
    const [updated] = await ctx.tx.update(executions).set({ activity }).where(eq(executions.id, row.id)).returning();
    await ctx.emit(row.id, { type: "execution.activity_changed", actor, payload: { activity } });
    return updated as ExecutionRow;
  }

  async failExecution(ctx: TxContext, row: ExecutionRow, error: ExecutionError, actor: Actor = "platform"): Promise<ExecutionRow> {
    const failed = await this.applyState(ctx, row, { to: "failed", actor, reason: error.code, error });
    await ctx.emit(row.id, {
      type: "execution.error",
      actor,
      payload: { code: error.code, message: this.redaction.redact(error.message), ...(error.stepId ? { stepId: error.stepId } : {}), ...(error.toolInvocationId ? { toolInvocationId: error.toolInvocationId } : {}) },
    });
    return failed;
  }

  // ---- authentication ---------------------------------------------------------------------------------------

  /** Checks the per-execution bearer token. Revoked (null hash) at terminal state, rotated on each claim. */
  async authenticate(executionId: string, token: string | undefined): Promise<ExecutionRow> {
    const row = (await this.db.select().from(executions).where(eq(executions.id, executionId)).limit(1))[0];
    if (!row || !token || !tokenMatches(token, row.executionTokenHash) || isTerminal(row.state as ExecutionState)) {
      throw new NexusError("UNAUTHENTICATED", "Invalid or revoked execution token");
    }
    return row;
  }

  private assertRunner(row: ExecutionRow, runnerId: string | undefined): void {
    if (runnerId !== undefined && row.runnerId !== runnerId) throw new NexusError("NOT_CLAIMABLE", "The execution is held by another runner");
  }

  // ---- claim ------------------------------------------------------------------------------------------------

  async claim(executionId: string, req: ClaimRequest): Promise<ClaimBundle> {
    const outcome = await this.events.run(async (ctx) => {
      let row = await this.lock(ctx.tx, executionId).catch(() => {
        throw new NexusError("NOT_CLAIMABLE", "Execution not found or not claimable");
      });
      const now = new Date();
      const leaseLive = row.runnerLeaseExpiresAt !== null && row.runnerLeaseExpiresAt > now;
      if (req.jobKind === "start" ? row.state !== "queued" : row.state !== "running" || leaseLive) {
        throw new NexusError("NOT_CLAIMABLE", `Execution is ${row.state} and cannot be claimed as ${req.jobKind}`);
      }
      // a conversation turn (`lease_mode = deferred`) leases lazily at its first exclusive call (spec 003, R7)
      if (req.jobKind === "start" && row.leaseMode !== "deferred" && !(await this.leases.holdsAll(ctx.tx, executionId, row.resourceScope))) {
        throw new NexusError("NOT_CLAIMABLE", "The execution is still waiting for an exclusive resource");
      }
      const { token, hash } = mintExecutionToken();
      if (req.jobKind === "start") row = await this.applyState(ctx, row, { to: "initializing", actor: "platform", reason: "claimed by runner" });
      const [claimed] = await ctx.tx
        .update(executions)
        .set({ runnerId: req.runnerId, runnerLeaseExpiresAt: new Date(now.getTime() + LEASE_TTL_S * 1000), executionTokenHash: hash })
        .where(eq(executions.id, executionId))
        .returning();
      row = claimed as ExecutionRow;

      const agent = (await ctx.tx.select().from(agents).where(eq(agents.id, row.agentId)).limit(1))[0];
      const credentialId = row.agentSnapshot.providerCredentialId;
      const modelId = row.agentSnapshot.modelId;
      if (!agent || !credentialId || !modelId) {
        await this.failExecution(ctx, row, { code: "PROVIDER_CREDENTIAL_MISSING", message: "The agent has no provider credential or model" });
        return { failed: "PROVIDER_CREDENTIAL_MISSING" as const };
      }
      let decrypted;
      try {
        decrypted = await this.providers.decryptForExecution(credentialId, { executionId, agentId: agent.id, ownerId: row.ownerId });
      } catch {
        await this.failExecution(ctx, row, { code: "PROVIDER_CREDENTIAL_MISSING", message: "The provider credential no longer exists" });
        return { failed: "PROVIDER_CREDENTIAL_MISSING" as const };
      }
      const own = await ctx.tx.select().from(transcriptEntries).where(eq(transcriptEntries.executionId, executionId)).orderBy(asc(transcriptEntries.version));
      // Spec 003: a conversation turn starts from the conversation so far (R1) and from the configuration frozen at its creation (R13).
      const turn = row.conversationId !== null && row.turnNumber !== null && row.turnKind !== null ? { conversationId: row.conversationId, number: row.turnNumber, kind: row.turnKind as "reply" | "handoff" } : null;
      const turnConfig = turn ? row.agentSnapshot.turnConfig : undefined;
      const prefix = turn ? await this.conversationContext(ctx.tx, turn.conversationId, turn.number) : { entries: [], tokensPerChar: null };
      const transcript = [...prefix.entries, ...own.map((t) => ({ role: t.role as TranscriptEntry["role"], content: t.content }))];
      const catalogEntry = await this.catalog.find(credentialId, modelId, ctx.tx);
      const window = {
        tokens: catalogEntry?.contextWindow ?? null,
        source: catalogEntry?.contextWindow ? ((catalogEntry.contextWindowSource as "provider" | "runtime_probe" | "assumed_default" | null) ?? "provider") : null,
      };
      const frozenKeys = turnConfig ? new Set(turnConfig.toolKeys) : undefined;
      const settings = (await ctx.tx.select().from(userSettings).where(eq(userSettings.ownerId, row.ownerId)).limit(1))[0];
      const lastStep = (await ctx.tx.select({ id: executionSteps.id, index: executionSteps.index }).from(executionSteps).where(eq(executionSteps.executionId, executionId)).orderBy(desc(executionSteps.index)).limit(1))[0];
      // Spec 004: the layered system text and the model-facing tools (persisted at the first claim, reused by later ones)
      let assembled;
      try {
        assembled = await this.promptAssembly.assembleForClaim(ctx.tx, {
          executionId, agentId: agent.id, ownerId: row.ownerId, memoryMode: agent.memoryMode as "none" | "persistent", resourceScope: row.resourceScope,
          jobKind: req.jobKind, instructions: turnConfig?.instructions ?? agent.instructions, frozenToolKeys: frozenKeys, handoff: turn?.kind === "handoff", conversationId: turn?.kind === "reply" ? turn.conversationId : undefined,
          modelId, window, firstUserEntry: row.task,
        });
      } catch (e) {
        if (e instanceof NexusError && e.code === "PROMPT_TOO_LARGE") {
          await this.failExecution(ctx, row, { code: "PROMPT_TOO_LARGE", message: e.message });
          return { failed: "PROMPT_TOO_LARGE" as const };
        }
        throw e;
      }
      let instructions: string;
      const memoryItems: string[] = []; // spec 004: memory is a prompt layer; the field is deprecated and always empty
      let manifest: ToolManifestEntry[];
      if (assembled) {
        instructions = assembled.system;
        manifest = assembled.tools;
      } else {
        // an execution that started before spec 004 has no stored prompt: it keeps the claim it always had
        const resolved = await this.toolResolution.resolveForAgent(agent.id, agent.memoryMode as "none" | "persistent", row.resourceScope, ctx.tx);
        const access = turn?.kind === "handoff" ? null : renderCard(
          (await ctx.tx
            .select({ name: resources.name, type: resources.type, resourceId: resources.id, machineName: environments.name })
            .from(permissionGrants)
            .innerJoin(resources, eq(resources.id, permissionGrants.resourceId))
            .leftJoin(environments, and(eq(resources.originKind, "environment"), eq(environments.id, resources.originId)))
            .where(and(eq(permissionGrants.agentId, agent.id), isNull(permissionGrants.revokedAt), isNull(resources.deletedAt)))
          ).filter((r) => row.resourceScope.includes(r.resourceId)),
        );
        instructions = [turnConfig?.instructions ?? agent.instructions, access].filter((p) => p !== null).join("\n\n");
        // a handoff turn acts on nothing; a turn's manifest can only shrink from what was frozen (the gateway still checks every call)
        manifest = turn?.kind === "handoff" ? [] : resolved.filter((r) => r.usable && (frozenKeys === undefined || frozenKeys.has(r.tool.key))).map((r) => ({ key: r.tool.key, description: r.tool.description, inputSchema: r.tool.inputSchema, kind: r.tool.kind as "global" | "resource" | "mcp" }));
      }
      const bundle: ClaimBundle = {
        execution: {
          id: row.id, task: row.task, limits: row.limits, transcriptVersion: row.transcriptVersion, nextStepIndex: lastStep ? lastStep.index + 1 : 0, ...(lastStep ? { lastStepId: lastStep.id } : {}),
          ...(turn ? { conversation: { id: turn.conversationId, turnNumber: turn.number, kind: turn.kind } } : {}),
        },
        agent: { id: agent.id, name: agent.name, instructions, memoryItems, ...(assembled ? { reminders: assembled.reminders } : {}) },
        model: {
          providerKind: decrypted.kind,
          ...(decrypted.baseUrl ? { baseUrl: decrypted.baseUrl } : {}),
          ...(decrypted.apiKey ? { apiKey: decrypted.apiKey } : {}),
          modelId,
          settings: ModelSettingsSchema.parse(turnConfig?.modelSettings ?? agent.modelSettings),
          captureEnabled: settings?.modelCaptureEnabled ?? true,
          supportsVision: catalogEntry?.supportsVision ?? false,
          ...(assembled ? { excerptChars: assembled.excerptChars } : {}),
          ...(turn
            ? {
                contextWindow: window.tokens,
                contextWindowSource: window.source,
                tokensPerChar: prefix.tokensPerChar,
              }
            : {}),
        },
        tools: manifest,
        transcript,
        executionToken: token,
        leaseTtlS: LEASE_TTL_S,
      };
      return { bundle };
    });
    if ("failed" in outcome) {
      throw new NexusError(outcome.failed, outcome.failed === "PROMPT_TOO_LARGE" ? "The execution could not start: the agent's prompt does not fit the model's context window" : "The execution could not start: the agent's provider credential is missing");
    }
    return outcome.bundle;
  }

  /**
   * The model context of a conversation (spec 003, data-model): the seed note (if any) + the sealed transcripts of the earlier
   * `reply` turns in `turn_number` order, skipping turns the provider rejected as too long. Read inside the claim transaction;
   * earlier turns are terminal and sealed, so it cannot change underneath. Nothing is summarised or dropped (FR-028).
   */
  private async conversationContext(tx: Tx, conversationId: string, beforeTurn: number): Promise<{ entries: TranscriptEntry[]; tokensPerChar: number | null }> {
    const conv = (await tx.select({ seedNote: conversations.seedNote, tokensPerChar: conversations.tokensPerChar }).from(conversations).where(eq(conversations.id, conversationId)).limit(1))[0];
    const earlier = await tx
      .select({ role: transcriptEntries.role, content: transcriptEntries.content })
      .from(transcriptEntries)
      .innerJoin(executions, eq(executions.id, transcriptEntries.executionId))
      .where(and(eq(executions.conversationId, conversationId), eq(executions.turnKind, "reply"), eq(executions.excludedFromContext, false), lt(executions.turnNumber, beforeTurn)))
      .orderBy(asc(executions.turnNumber), asc(transcriptEntries.version));
    const entries: TranscriptEntry[] = [];
    if (conv?.seedNote) entries.push({ role: "user", content: [{ type: "text", text: `${HANDOFF_SEED_PREFIX}\n\n${conv.seedNote}` }] });
    entries.push(...earlier.map((t) => ({ role: t.role as TranscriptEntry["role"], content: t.content })));
    return { entries, tokensPerChar: conv?.tokensPerChar != null ? Number(conv.tokensPerChar) : null };
  }

  // ---- heartbeat --------------------------------------------------------------------------------------------

  async heartbeat(row: ExecutionRow, runnerId: string): Promise<HeartbeatResponse> {
    this.assertRunner(row, runnerId);
    const expires = new Date(Date.now() + LEASE_TTL_S * 1000);
    const fresh = (await this.db.update(executions).set({ runnerLeaseExpiresAt: expires }).where(eq(executions.id, row.id)).returning())[0] ?? row;
    const rem = remainingLimits({ limits: fresh.limits, stepsCompleted: fresh.stepCount, startedAt: fresh.startedAt ?? fresh.createdAt, now: new Date(), spendUsd: fresh.usage.estCostUsd ?? 0 });
    // Spec 003: owner messages waiting for this turn (only a reply turn takes them; tasks omit the field)
    let inbox: HeartbeatResponse["inbox"];
    if (fresh.conversationId !== null) {
      const [pending] = fresh.turnKind === "reply"
        ? await this.db.select({ n: count() }).from(conversationMessages).where(and(eq(conversationMessages.conversationId, fresh.conversationId), eq(conversationMessages.status, "pending")))
        : [undefined];
      inbox = { pending: pending?.n ?? 0 };
    }
    return {
      leaseExpiresAt: expires.toISOString(),
      controls: { cancel: fresh.cancelRequestedAt !== null, pause: fresh.pauseRequestedAt !== null },
      limits: { stepsLeft: rem.stepsLeft, secondsLeft: rem.secondsLeft, spendLeftUsd: rem.spendLeftUsd },
      ...(inbox ? { inbox } : {}),
    };
  }

  // ---- steps ------------------------------------------------------------------------------------------------

  async startStep(executionId: string, runnerId: string | undefined, req: StepStartRequest): Promise<{ stepId: string }> {
    const out = await this.events.run(async (ctx): Promise<{ stepId: string } | { limit: string }> => {
      let row = await this.lock(ctx.tx, executionId);
      this.assertRunner(row, runnerId);
      if (row.state !== "initializing" && row.state !== "running") throw new NexusError("INVALID_TRANSITION", `Execution is ${row.state}; no new step can start`);
      if (row.cancelRequestedAt) throw new NexusError("INVALID_TRANSITION", "Cancellation was requested; no new step can start");
      const existing = (await ctx.tx.select().from(executionSteps).where(and(eq(executionSteps.executionId, executionId), eq(executionSteps.index, req.index))).limit(1))[0];
      if (existing) return { stepId: existing.id };
      const hit = evaluateLimits({ limits: row.limits, stepsCompleted: row.stepCount, startedAt: row.startedAt ?? row.createdAt, now: new Date(), spendUsd: row.usage.estCostUsd ?? 0 });
      if (hit) {
        await ctx.emit(executionId, { type: "limit.reached", actor: "platform", payload: { limit: hit.limit, value: hit.value } });
        await this.failExecution(ctx, row, { code: "LIMIT_REACHED", message: `Limit reached: ${hit.limit} (${String(hit.value)})` });
        // returned (not thrown) so the failure commits; the caller turns it into 409 LIMIT_REACHED
        return { limit: hit.limit };
      }
      if (row.state === "initializing") row = await this.applyState(ctx, row, { to: "running", actor: "platform" });
      const stepId = uuidv7();
      await ctx.tx.insert(executionSteps).values({ id: stepId, executionId, index: req.index, modelId: req.modelId, providerKind: row.agentSnapshot.providerKind ?? "unknown" });
      await ctx.emit(executionId, { type: "step.started", actor: "runtime", stepId, payload: { index: req.index } });
      await ctx.emit(executionId, { type: "model.call_started", actor: "runtime", stepId, payload: { modelId: req.modelId, provider: row.agentSnapshot.providerKind ?? "unknown" } });
      await this.setActivity(ctx, row, "thinking", "platform");
      return { stepId };
    });
    if ("limit" in out) throw new NexusError("LIMIT_REACHED", `Limit reached: ${out.limit}`);
    return out;
  }

  async reportRetry(executionId: string, stepId: string, report: RetryReport): Promise<void> {
    await this.events.run(async (ctx) => {
      const row = await this.lock(ctx.tx, executionId);
      const step = (await ctx.tx.select().from(executionSteps).where(and(eq(executionSteps.id, stepId), eq(executionSteps.executionId, executionId))).limit(1))[0];
      if (!step) throw notFound("Step");
      await ctx.tx.update(executionSteps).set({ retries: report.attempt }).where(eq(executionSteps.id, stepId));
      await ctx.emit(row.id, { type: "model.retry_scheduled", actor: "runtime", stepId, payload: { attempt: report.attempt, delayMs: report.delayMs, error: report.error } });
    });
  }

  async completeStep(executionId: string, stepId: string, c: StepCompletion): Promise<StepCompletionResponse> {
    return this.events.run(async (ctx) => {
      const row = await this.lock(ctx.tx, executionId);
      const step = (await ctx.tx.select().from(executionSteps).where(and(eq(executionSteps.id, stepId), eq(executionSteps.executionId, executionId))).limit(1))[0];
      if (!step) throw notFound("Step");
      if (step.status !== "running") throw new NexusError("INVALID_TRANSITION", "The step is already finished");

      const credId = row.agentSnapshot.providerCredentialId;
      const entry = credId ? await this.catalog.find(credId, c.modelIdUsed, ctx.tx) : undefined;
      const cost = entry
        ? estimateCostUsd(c.usage, {
            inputPerMTok: entry.priceInputPerMtok === null ? null : Number(entry.priceInputPerMtok),
            outputPerMTok: entry.priceOutputPerMtok === null ? null : Number(entry.priceOutputPerMtok),
            cacheReadPerMTok: entry.priceCacheReadPerMtok === null ? null : Number(entry.priceCacheReadPerMtok),
            source: entry.priceSource as "published" | "user" | "none",
          })
        : null;

      let captureBlobId: string | null = null;
      const settings = (await ctx.tx.select().from(userSettings).where(eq(userSettings.ownerId, row.ownerId)).limit(1))[0];
      if (c.capture && (settings?.modelCaptureEnabled ?? true)) {
        const days = settings?.retentionModelCaptureDays ?? 30;
        const blob = await this.blobs.put({
          kind: "model_capture",
          contentType: "application/json",
          data: Buffer.from(JSON.stringify(this.redaction.redactJson({ request: c.capture.request, response: c.capture.response, usage: c.usage, estCostUsd: cost }))),
          deleteAfter: new Date(Date.now() + days * 86_400_000),
        });
        captureBlobId = blob.id;
      }

      await ctx.tx
        .update(executionSteps)
        .set({
          status: c.stopReason === "error" ? "failed" : "completed",
          stopReason: c.stopReason,
          modelId: c.modelIdUsed,
          usage: c.usage,
          estCostUsd: cost === null ? null : String(cost),
          endedAt: new Date(),
          captureBlobId,
        })
        .where(eq(executionSteps.id, stepId));

      const prev = row.usage;
      const usage = {
        inputTokens: prev.inputTokens + c.usage.inputTokens,
        outputTokens: prev.outputTokens + c.usage.outputTokens,
        cacheReadTokens: (prev.cacheReadTokens ?? 0) + (c.usage.cacheReadTokens ?? 0),
        estCostUsd: cost === null ? prev.estCostUsd : (prev.estCostUsd ?? 0) + cost,
      };
      const [updated] = await ctx.tx.update(executions).set({ usage, stepCount: row.stepCount + 1 }).where(eq(executions.id, executionId)).returning();
      let fresh = updated as ExecutionRow;
      for (const hook of this.stepCompletedHooks) await hook(ctx, fresh, { usage: c.usage, modelIdUsed: c.modelIdUsed, promptChars: c.promptChars, costUsd: cost });

      await ctx.emit(executionId, {
        type: "model.call_completed",
        actor: "runtime",
        stepId,
        payload: { modelId: c.modelIdUsed, stopReason: c.stopReason, usage: c.usage, estCostUsd: cost, captureAvailable: captureBlobId !== null },
      });
      if (c.stopReason === "refusal") {
        await ctx.emit(executionId, {
          type: "model.refused",
          actor: "runtime",
          stepId,
          payload: { modelId: c.modelIdUsed, ...(c.refusal?.category ? { category: c.refusal.category } : {}), ...(c.modelIdUsed !== step.modelId ? { fallbackModelId: c.modelIdUsed } : {}) },
        });
      }

      const response: StepCompletionResponse = { estCostUsd: cost };
      // Limits matter only when the run would continue (a final answer is never discarded).
      if (c.stopReason === "tool_use" && !isTerminal(fresh.state as ExecutionState)) {
        const hit = evaluateLimits({ limits: fresh.limits, stepsCompleted: fresh.stepCount, startedAt: fresh.startedAt ?? fresh.createdAt, now: new Date(), spendUsd: fresh.usage.estCostUsd ?? 0 });
        if (hit) {
          await ctx.emit(executionId, { type: "limit.reached", actor: "platform", payload: { limit: hit.limit, value: hit.value } });
          fresh = await this.failExecution(ctx, fresh, { code: "LIMIT_REACHED", message: `Limit reached: ${hit.limit} (${String(hit.value)})`, stepId });
          response.limitReached = hit.limit;
        }
      }
      return response;
    });
  }

  // ---- transcript & events ----------------------------------------------------------------------------------

  async appendTranscript(executionId: string, req: TranscriptAppend): Promise<{ version: number }> {
    return this.db.transaction(async (tx) => {
      const row = await this.lock(tx, executionId);
      if (row.transcriptVersion !== req.expectedVersion) {
        throw new NexusError("VERSION_CONFLICT", "Transcript version mismatch", { context: { currentVersion: row.transcriptVersion } });
      }
      let v = row.transcriptVersion;
      for (const e of req.entries) {
        v += 1;
        await tx.insert(transcriptEntries).values({ executionId, version: v, role: e.role, content: this.redaction.redactJson(e.content) });
      }
      await tx.update(executions).set({ transcriptVersion: v }).where(eq(executions.id, executionId));
      return { version: v };
    });
  }

  async runtimeEvents(executionId: string, runnerId: string | undefined, events: readonly RuntimeEvent[]): Promise<void> {
    await this.events.run(async (ctx) => {
      let row = await this.lock(ctx.tx, executionId);
      this.assertRunner(row, runnerId);
      for (const ev of events) {
        if (ev.type === "agent.message") await ctx.emit(executionId, { type: "agent.message", actor: "agent", payload: { text: ev.payload.text } });
        else row = await this.setActivity(ctx, row, ev.payload.activity, "runtime");
      }
    });
  }

  // ---- approval hand-back ------------------------------------------------------------------------------------

  /**
   * `waiting_for_approval → running` + a `continue` job, once EVERY request of the execution is decided and no runner is
   * still attached (a live runner is finishing its step and calls this itself from `finish`). Returns whether it resumed.
   */
  async resumeAfterApproval(ctx: TxContext, executionId: string): Promise<boolean> {
    const row = await this.lock(ctx.tx, executionId);
    if (row.state !== "waiting_for_approval") return false;
    if (row.runnerId !== null && row.runnerLeaseExpiresAt !== null && row.runnerLeaseExpiresAt > new Date()) return false;
    const [pending] = await ctx.tx.select({ n: count() }).from(approvalRequests).where(and(eq(approvalRequests.executionId, executionId), eq(approvalRequests.status, "pending")));
    if ((pending?.n ?? 0) > 0) return false;
    if (row.cancelRequestedAt !== null) return false; // the cancel flow ends it
    await this.applyState(ctx, row, { to: "running", actor: "platform", reason: "approval decided", activity: "thinking" });
    ctx.afterCommit(() => {
      void this.dispatcher.enqueue("continue", executionId, row.transcriptVersion, randomBytes(4).toString("hex")).catch(() => undefined);
    });
    return true;
  }

  // ---- finish -----------------------------------------------------------------------------------------------

  async finish(executionId: string, runnerId: string | undefined, req: FinishRequest): Promise<void> {
    await this.events.run(async (ctx) => {
      const row = await this.lock(ctx.tx, executionId);
      this.assertRunner(row, runnerId);
      switch (req.outcome) {
        case "completed": {
          const done = await this.applyState(ctx, row, { to: "completed", actor: "runtime", result: req.result });
          await ctx.emit(executionId, { type: "execution.result", actor: "agent", payload: { result: done.result ?? "" } });
          return;
        }
        case "failed":
          await this.failExecution(ctx, row, { code: req.error.code, message: req.error.message, ...(req.error.provider ? { provider: req.error.provider } : {}) }, "runtime");
          return;
        case "cancelled":
          await this.applyState(ctx, row, { to: "cancelled", actor: "runtime", reason: "cancelled by user request" });
          return;
        case "suspended": {
          const release = { runnerId: null, runnerLeaseExpiresAt: null, executionTokenHash: null };
          if (req.reason === "held") {
            // Stay `running`, but let go of the runner so the `continue` job queued when the hold ends can claim it.
            await ctx.tx.update(executions).set(release).where(eq(executions.id, executionId));
            return;
          }
          if (req.reason === "paused") {
            if (row.state === "running") await this.applyState(ctx, row, { to: "paused", actor: "runtime", reason: "paused by user" });
            await ctx.tx.update(executions).set(release).where(eq(executions.id, executionId));
            return;
          }
          // approval_pending: the gateway already moved the execution to `waiting_for_approval` when it queued the request
          if (row.state === "running") await this.applyState(ctx, row, { to: "waiting_for_approval", actor: "runtime", reason: req.reason });
          await ctx.tx.update(executions).set(release).where(eq(executions.id, executionId));
          // every request may have been decided while the runner was still finishing: nobody else would wake it then
          await this.resumeAfterApproval(ctx, executionId);
          return;
        }
      }
    });
  }
}
