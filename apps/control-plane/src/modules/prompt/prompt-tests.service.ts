import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { Inject, Injectable, Optional } from "@nestjs/common";
import {
  ModelSettingsSchema, PromptTestResultRequestSchema, type PromptTestBundle, type PromptTestCreate, type PromptTestCreated, type PromptTestResultRequest,
  type PromptTestView, PROMPT_TEST_TIMEOUT_MS,
} from "@nexus/contracts";
import { uuidv7 } from "@nexus/domain";
import type { Queue } from "bullmq";
import { and, eq, inArray, isNull, lt } from "drizzle-orm";
import { maskPointers } from "../../common/json-pointer.js";
import { NexusError, notFound } from "../../common/errors.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { agents, promptTests, tools } from "../../infra/db/schema/index.js";
import type { PromptTestResultJson } from "../../infra/db/schema/prompt.js";
import { PROMPT_TESTS_QUEUE_TOKEN } from "../../infra/queue/queue.module.js";
import { RedactionService } from "../../infra/redaction/redaction.module.js";
import { AuditService } from "../audit/audit.service.js";
import { ProvidersService } from "../providers/providers.service.js";
import { DryRunAuthorizer } from "./dry-run-authorizer.js";
import { PromptPreviewService } from "./prompt-preview.service.js";

const TEST_TTL_MS = 60 * 60_000;
const STUCK_AFTER_MS = 2 * 60_000;
const MAX_ACTIVE_PER_OWNER = 4;
const hashToken = (t: string): Buffer => createHash("sha256").update(t).digest();

type Row = typeof promptTests.$inferSelect;

/**
 * Prompt Tests (FR-021, R18): a dry run of one model step with the exact prompt a run would get. A Test is never an execution: it has
 * no transcript, no tool invocation, no history entry and no event (SC-016). The runtime calls the model once; every proposed tool call is
 * only LABELLED by the read-only dry-run authorizer.
 */
@Injectable()
export class PromptTestsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(PromptPreviewService) private readonly preview: PromptPreviewService,
    @Inject(ProvidersService) private readonly providers: ProvidersService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(RedactionService) private readonly redaction: RedactionService,
    @Inject(DryRunAuthorizer) private readonly dryRun: DryRunAuthorizer,
    @Optional() @Inject(PROMPT_TESTS_QUEUE_TOKEN) private readonly queue: Queue | undefined,
  ) {}

  async create(ownerId: string, agentId: string, body: PromptTestCreate): Promise<PromptTestCreated> {
    const agent = (await this.db.select().from(agents).where(and(eq(agents.id, agentId), eq(agents.ownerId, ownerId), isNull(agents.deletedAt))).limit(1))[0];
    if (!agent) throw notFound("Agent");
    if (!agent.providerCredentialId || !agent.modelId) throw new NexusError("PROVIDER_CREDENTIAL_MISSING", "The agent has no provider credential or model to test with");
    const active = (await this.db.select({ id: promptTests.id }).from(promptTests).where(and(eq(promptTests.ownerId, ownerId), inArray(promptTests.state, ["queued", "running"]))))
      .length;
    if (active + body.configs.length > MAX_ACTIVE_PER_OWNER) throw new NexusError("PROMPT_TEST_LIMIT", `At most ${String(MAX_ACTIVE_PER_OWNER)} tests can wait or run at the same time. Wait for the running ones to finish.`);

    const sample = this.redaction.redact(body.sampleMessage);
    const built: Array<{ cfg: PromptTestCreate["configs"][number]; b: Awaited<ReturnType<PromptPreviewService["build"]>> }> = [];
    for (const cfg of body.configs) {
      const override = { baseMode: cfg.baseMode, ...(cfg.customText !== undefined ? { customText: cfg.customText } : {}) };
      const b = await this.preview.build(ownerId, agentId, { sampleRequest: sample, override });
      if (!b.preview.fits) throw new NexusError("PROMPT_TOO_LARGE", `Configuration ${cfg.label} does not fit the model's context window.`, { context: { estimateTokens: b.promptTokens, limitTokens: b.preview.limitTokens, windowTokens: b.preview.windowTokens, modelId: agent.modelId } });
      built.push({ cfg, b });
    }
    const groupId = uuidv7();
    const now = new Date();
    const created: PromptTestCreated["tests"] = [];
    await this.db.transaction(async (tx) => {
      for (const { cfg, b } of built) {
        const id = uuidv7();
        await tx.insert(promptTests).values({
          id, ownerId, agentId, groupId, label: cfg.label, config: { baseMode: cfg.baseMode, ...(cfg.customText !== undefined ? { customText: cfg.customText } : {}) },
          sampleText: sample, systemText: b.preview.system, tools: b.tools, state: "queued", createdAt: now, expiresAt: new Date(now.getTime() + TEST_TTL_MS),
        });
        created.push({ id, label: cfg.label });
        await this.audit.record({ actorKind: "user", actorId: ownerId, action: "agent.prompt_tested", targetKind: "agent", targetId: agentId, outcome: "success", details: { promptTestId: id, groupId, configs: [cfg.baseMode] } }, tx);
      }
    });
    for (const t of created) await this.enqueue(t.id);
    return { groupId, tests: created };
  }

  private async enqueue(testId: string): Promise<void> {
    try {
      if (!this.queue) throw new Error("job queue is not available");
      await this.queue.add("prompt-test", { testId, enqueuedAt: new Date().toISOString() }, { jobId: `prompt-test-${testId}`, attempts: 1 });
    } catch {
      await this.db.update(promptTests).set({ state: "failed", error: { code: "QUEUE_UNAVAILABLE", message: "The job queue is unavailable; the test did not start" } }).where(and(eq(promptTests.id, testId), eq(promptTests.state, "queued")));
    }
  }

  private view(r: Row): PromptTestView {
    const result = r.result;
    return {
      id: r.id, label: r.label as "A" | "B", groupId: r.groupId, state: r.state as PromptTestView["state"], config: r.config,
      promptTokens: Math.ceil((r.systemText.length + JSON.stringify(r.tools).length + r.sampleText.length) / 3),
      ...(result ? { result: { text: result.text, toolCalls: result.toolCalls.map((c) => ({ name: c.name, input: c.input, verdict: c.verdict, ...(c.reason ? { reason: c.reason } : {}) })), durationMs: result.durationMs, outputTokens: result.outputTokens } } : {}),
      ...(r.error ? { error: r.error } : {}),
    };
  }

  async get(ownerId: string, id: string): Promise<PromptTestView> {
    const row = (await this.db.select().from(promptTests).where(and(eq(promptTests.id, id), eq(promptTests.ownerId, ownerId))).limit(1))[0];
    if (!row || row.expiresAt.getTime() <= Date.now()) throw notFound("Prompt test");
    return this.view(row);
  }

  /** Runtime service token: `queued → running`, mints the per-test token and returns the one-step request. */
  async claim(testId: string, runnerId: string): Promise<PromptTestBundle> {
    const out = await this.db.transaction(async (tx) => {
      const row = (await tx.select().from(promptTests).where(eq(promptTests.id, testId)).for("update").limit(1))[0];
      if (!row || row.state !== "queued" || row.expiresAt.getTime() <= Date.now()) throw new NexusError("NOT_CLAIMABLE", "The test is not waiting to be claimed");
      const agent = (await tx.select().from(agents).where(eq(agents.id, row.agentId)).limit(1))[0];
      if (!agent || !agent.providerCredentialId || !agent.modelId) {
        await tx.update(promptTests).set({ state: "failed", error: { code: "PROVIDER_CREDENTIAL_MISSING", message: "The agent has no provider credential or model" } }).where(eq(promptTests.id, testId));
        return { failed: true as const };
      }
      const token = randomBytes(32).toString("base64url");
      await tx.update(promptTests).set({ state: "running", tokenHash: hashToken(token), runnerId }).where(eq(promptTests.id, testId));
      const decrypted = await this.providers.decryptForPromptTest(row.ownerId, agent.providerCredentialId, testId);
      const bundle: PromptTestBundle = {
        testId, testToken: token,
        model: { providerKind: decrypted.kind, ...(decrypted.baseUrl ? { baseUrl: decrypted.baseUrl } : {}), ...(decrypted.apiKey ? { apiKey: decrypted.apiKey } : {}), modelId: agent.modelId, settings: ModelSettingsSchema.parse(agent.modelSettings) },
        system: row.systemText, tools: row.tools,
        transcript: [{ role: "user", content: [{ type: "text", text: row.sampleText }] }],
        timeoutMs: PROMPT_TEST_TIMEOUT_MS,
      };
      return { bundle };
    });
    if ("failed" in out) throw new NexusError("PROVIDER_CREDENTIAL_MISSING", "The test could not start: the agent has no provider credential");
    return out.bundle;
  }

  /** The per-test token, valid only while the test runs; revoked by `/result`. */
  async authenticate(testId: string, token: string | undefined): Promise<void> {
    const row = (await this.db.select({ state: promptTests.state, tokenHash: promptTests.tokenHash }).from(promptTests).where(eq(promptTests.id, testId)).limit(1))[0];
    const ok = row && row.state === "running" && row.tokenHash !== null && token !== undefined && row.tokenHash.length === 32 && timingSafeEqual(row.tokenHash, hashToken(token));
    if (!ok) throw new NexusError("UNAUTHENTICATED", "Invalid or revoked prompt test token");
  }

  async submitResult(testId: string, raw: unknown): Promise<void> {
    const body: PromptTestResultRequest = PromptTestResultRequestSchema.parse(raw);
    const row = (await this.db.select().from(promptTests).where(eq(promptTests.id, testId)).limit(1))[0];
    if (!row) throw notFound("Prompt test");
    if (body.outcome === "failed") {
      await this.db.update(promptTests).set({ state: "failed", error: { code: body.error.code, message: this.redaction.redact(body.error.message) }, tokenHash: null }).where(eq(promptTests.id, testId));
      this.providers.releasePromptTestSecrets(testId);
      return;
    }
    // every proposed call is only LABELLED: nothing runs, nothing is requested, nothing is recorded outside this row
    const toolRows = await this.db.select({ key: tools.key, sensitive: tools.sensitiveParams }).from(tools).where(inArray(tools.key, row.tools.map((t) => t.key)));
    const sensitive = new Map(toolRows.map((t) => [t.key, t.sensitive]));
    const toolCalls = [];
    for (const call of body.toolCalls) {
      const label = await this.dryRun.label({ ownerId: row.ownerId, agentId: row.agentId, offered: row.tools }, call);
      const masked = this.redaction.redactJson(maskPointers(call.input ?? {}, sensitive.get(call.name) ?? []));
      toolCalls.push({ name: call.name, input: masked, verdict: label.verdict, ...(label.reason ? { reason: this.redaction.redact(label.reason) } : {}) });
    }
    const result: PromptTestResultJson = { text: this.redaction.redact(body.text), toolCalls, durationMs: body.durationMs, promptTokens: body.usage.inputTokens, outputTokens: body.usage.outputTokens };
    await this.db.update(promptTests).set({ state: "done", result, tokenHash: null }).where(eq(promptTests.id, testId));
    this.providers.releasePromptTestSecrets(testId);
  }

  /** Stuck tests fail with TIMEOUT after 2 min; every test older than 1 h is deleted. Returns what it did, for tests. */
  async sweep(now: Date = new Date()): Promise<{ timedOut: number; deleted: number }> {
    const stuck = await this.db
      .update(promptTests)
      .set({ state: "failed", error: { code: "TIMEOUT", message: "The test did not finish in time" }, tokenHash: null })
      .where(and(inArray(promptTests.state, ["queued", "running"]), lt(promptTests.createdAt, new Date(now.getTime() - STUCK_AFTER_MS))))
      .returning({ id: promptTests.id });
    for (const s of stuck) this.providers.releasePromptTestSecrets(s.id);
    const gone = await this.db.delete(promptTests).where(lt(promptTests.expiresAt, now)).returning({ id: promptTests.id });
    return { timedOut: stuck.length, deleted: gone.length };
  }
}
