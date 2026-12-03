import { randomBytes } from "node:crypto";
import { Inject, Injectable, type OnApplicationShutdown } from "@nestjs/common";
import {
  type EnvEndpoints,
  type Environment,
  type EnvironmentCreateBody,
  EnvironmentCreateBodySchema,
  type EnvironmentDetail,
  type EnvironmentState,
  type EnvironmentStats,
  type EnvironmentSummary,
  type EnvironmentTemplate,
  type EnvRuntimeEvent,
  type ImageStatus,
  type TemplateManifest,
} from "@nexus/contracts";
import { canTransitionEnvironment, uuidv7 } from "@nexus/domain";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { NexusError, notFound } from "../../common/errors.js";
import { isUniqueViolation } from "../../common/pg-errors.js";
import { CONFIG, type NexusConfig } from "../../infra/config/config.js";
import { CRYPTO, type CryptoService } from "../../infra/crypto/crypto.service.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { environments, environmentTemplates, resources } from "../../infra/db/schema/index.js";
import { RedactionService } from "../../infra/redaction/redaction.module.js";
import { AuditService } from "../audit/audit.service.js";
import { EventWriterService, type TxContext } from "../executions/event-writer.service.js";
import { ResourcesService } from "../resources/resources.service.js";
import { ResourceLossService } from "./event-sync.service.js";
import { RuntimeCapacityError, RuntimeClientError, RuntimeTemplateUnavailableError, RuntimeUnreachableError, type RuntimeClient } from "./runtime.client.js";

/** DI token for the environment-runtime client (tests substitute a fake). */
export const ENV_RUNTIME = Symbol("NEXUS_ENV_RUNTIME");

type Row = typeof environments.$inferSelect;
type TemplateRow = typeof environmentTemplates.$inferSelect;

export interface EnvironmentChange {
  readonly environmentId: string;
  readonly ownerId: string;
  readonly status: EnvironmentState;
  readonly statusReason: string | null;
}
export interface ImageChange {
  readonly templateKey: string;
  readonly imageStatus: ImageStatus;
  readonly line?: string;
}

const nameTaken = (): NexusError => new NexusError("VALIDATION_FAILED", "An environment with this name already exists", { status: 409, issues: [{ path: ["name"], message: "already in use" }] });
const runtimeDown = (e: unknown): NexusError => new NexusError("INTEGRATION_UNREACHABLE", e instanceof Error ? e.message : "The environment runtime is not available");
const invalidState = (id: string, from: string, action: string): NexusError => new NexusError("INVALID_TRANSITION", `Environment cannot ${action} while ${from}`, { context: { environmentId: id, from } });

const toEnvironment = (r: Row, templateKey: string): Environment => ({
  id: r.id,
  name: r.name,
  templateId: r.templateId,
  templateKey,
  status: r.status as EnvironmentState,
  statusReason: r.statusReason,
  cpuCores: Number(r.cpuCores),
  memoryMb: r.memoryMb,
  resolution: r.resolution,
  paramsPending: r.paramsPending,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

const toTemplate = (t: TemplateRow): EnvironmentTemplate => ({ id: t.id, key: t.key, name: t.name, imageStatus: t.imageStatus as ImageStatus, imageError: t.imageError, manifest: t.manifest });

/** Why the execution timelines say a resource went away (the cause of leaving `running`). */
function lossReason(to: EnvironmentState, reason: string | null): string {
  if (to === "stopping") return "The environment was stopped";
  if (to === "restarting") return "The environment is restarting";
  if (to === "deleting") return "The environment was deleted";
  return reason ?? "The environment stopped unexpectedly";
}

/** Human-readable reason shown on a failed environment (US5-AS5). Never contains secrets. */
export function failureReason(e: unknown): string {
  if (e instanceof RuntimeCapacityError) {
    const { requested, available } = e.capacity;
    return `Not enough capacity: needs ${String(requested.cpuCores)} CPU / ${String(requested.memoryMb)} MB, available ${String(available.cpuCores)} CPU / ${String(available.memoryMb)} MB`;
  }
  if (e instanceof RuntimeTemplateUnavailableError) return `Template image is not ready: ${e.message}`;
  if (e instanceof RuntimeUnreachableError) return "The environment runtime is not available";
  if (e instanceof RuntimeClientError) return `Environment runtime error (${e.code}): ${e.message}`;
  return "Unexpected error while provisioning the environment";
}

@Injectable()
export class EnvironmentsService implements OnApplicationShutdown {
  private readonly listeners = new Set<(c: EnvironmentChange) => void>();
  private readonly imageListeners = new Set<(c: ImageChange) => void>();
  private readonly removedListeners = new Set<(e: { environmentId: string; ownerId: string }) => void>();
  private readonly inflight = new Set<Promise<void>>();
  private readonly endpoints = new Map<string, EnvEndpoints>();

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: NexusConfig,
    @Inject(CRYPTO) private readonly crypto: CryptoService,
    @Inject(ENV_RUNTIME) private readonly runtime: RuntimeClient,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(RedactionService) private readonly redaction: RedactionService,
    @Inject(ResourcesService) private readonly resources: ResourcesService,
    @Inject(EventWriterService) private readonly events: EventWriterService,
    @Inject(ResourceLossService) private readonly loss: ResourceLossService,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    await this.idle();
  }

  /** Resolves when every background provisioning/lifecycle task has finished (tests and shutdown). */
  async idle(): Promise<void> {
    while (this.inflight.size > 0) await Promise.allSettled([...this.inflight]);
  }

  /** @internal */
  toDto(row: Row, templateKey: string): Environment {
    return toEnvironment(row, templateKey);
  }

  onChange(listener: (c: EnvironmentChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  /** Fires after an environment's row is gone (delete finished). */
  onRemoved(listener: (e: { environmentId: string; ownerId: string }) => void): () => void {
    this.removedListeners.add(listener);
    return () => this.removedListeners.delete(listener);
  }
  /** @internal for the lifecycle service. */
  notifyRemoved(e: { environmentId: string; ownerId: string }): void {
    for (const l of this.removedListeners) {
      try { l(e); } catch { /* a failing listener must not break the lifecycle */ }
    }
  }
  onImageChange(listener: (c: ImageChange) => void): () => void {
    this.imageListeners.add(listener);
    return () => this.imageListeners.delete(listener);
  }

  /** @internal runs a lifecycle step in the background; `idle()` waits for it. */
  background(task: () => Promise<void>): void {
    const p = task().catch(() => undefined).finally(() => { this.inflight.delete(p); });
    this.inflight.add(p);
  }

  /** @internal */
  notify(row: Row): void {
    const change: EnvironmentChange = { environmentId: row.id, ownerId: row.ownerId, status: row.status as EnvironmentState, statusReason: row.statusReason };
    for (const l of this.listeners) {
      try { l(change); } catch { /* a failing listener must not break the lifecycle */ }
    }
  }

  // ---- templates ------------------------------------------------------------------------------------------------

  private async templateById(id: string): Promise<TemplateRow> {
    const t = (await this.db.select().from(environmentTemplates).where(eq(environmentTemplates.id, id)).limit(1))[0];
    if (!t) throw notFound("Template");
    return t;
  }

  /** Lists templates with the runtime's view of each image (the DB value is used when the runtime is down). */
  async listTemplates(): Promise<EnvironmentTemplate[]> {
    const rows = await this.db.select().from(environmentTemplates).orderBy(asc(environmentTemplates.key));
    const out: EnvironmentTemplate[] = [];
    for (const row of rows) {
      let current = row;
      try {
        const s = await this.runtime.imageStatus(row.key);
        if (s.status !== row.imageStatus || (s.digest ?? "") !== row.imageDigest) current = await this.applyImage(row.key, s.status, s.digest, s.error);
      } catch {
        // runtime unavailable: report the last known state
      }
      out.push(toTemplate(current));
    }
    return out;
  }

  private async applyImage(key: string, status: ImageStatus, digest?: string, error?: string): Promise<TemplateRow> {
    const set: Partial<typeof environmentTemplates.$inferInsert> = { imageStatus: status, imageError: status === "failed" ? (error ?? "image build failed") : null, updatedAt: new Date() };
    if (digest !== undefined) set.imageDigest = digest;
    const rows = await this.db.update(environmentTemplates).set(set).where(eq(environmentTemplates.key, key)).returning();
    const row = rows[0];
    if (!row) throw notFound("Template");
    return row;
  }

  async prepareTemplate(templateId: string): Promise<EnvironmentTemplate> {
    const t = await this.templateById(templateId);
    try {
      await this.runtime.prepareImage(t.key);
    } catch (e) {
      throw runtimeDown(e);
    }
    const row = await this.applyImage(t.key, "building");
    for (const l of this.imageListeners) l({ templateKey: t.key, imageStatus: "building" });
    return toTemplate(row);
  }

  // ---- create / read --------------------------------------------------------------------------------------------

  /** @internal */
  validateParams(manifest: TemplateManifest, body: { cpuCores: number; memoryMb: number; resolution?: { width: number; height: number } | undefined }): { width: number; height: number } {
    const p = manifest.params;
    const issues: Array<{ path: string[]; message: string }> = [];
    if (body.cpuCores < p.cpuCores.min || body.cpuCores > p.cpuCores.max) issues.push({ path: ["cpuCores"], message: `must be between ${String(p.cpuCores.min)} and ${String(p.cpuCores.max)}` });
    if (body.memoryMb < p.memoryMb.min || body.memoryMb > p.memoryMb.max) issues.push({ path: ["memoryMb"], message: `must be between ${String(p.memoryMb.min)} and ${String(p.memoryMb.max)}` });
    const res = body.resolution ?? p.resolution.default;
    if (!p.resolution.allowed.some((r) => r.width === res.width && r.height === res.height)) issues.push({ path: ["resolution"], message: "is not offered by this template" });
    if (issues.length > 0) throw new NexusError("VALIDATION_FAILED", "Parameters are outside the template's bounds", { issues });
    return res;
  }

  async create(ownerId: string, raw: EnvironmentCreateBody): Promise<Environment> {
    const body = EnvironmentCreateBodySchema.parse(raw);
    const template = await this.templateById(body.templateId);
    const resolution = this.validateParams(template.manifest, body);
    const token = this.crypto.encrypt(randomBytes(32).toString("base64url"));
    const password = this.crypto.encrypt(randomBytes(18).toString("base64url"));
    const master = this.crypto.encrypt(randomBytes(32).toString("base64url"));
    const id = uuidv7();
    let row: Row;
    try {
      row = await this.db.transaction(async (tx) => {
        const rows = await tx
          .insert(environments)
          .values({
            id,
            ownerId,
            name: body.name,
            templateId: template.id,
            cpuCores: String(body.cpuCores),
            memoryMb: body.memoryMb,
            resolution,
            status: "creating",
            envAgentTokenCiphertext: token.ciphertext,
            streamPasswordCiphertext: password.ciphertext,
            streamMasterTokenCiphertext: master.ciphertext,
            keyVersion: Math.max(token.keyVersion, password.keyVersion, master.keyVersion),
          })
          .returning();
        await this.audit.record({ actorKind: "user", actorId: ownerId, action: "environment.created", targetKind: "environment", targetId: id, outcome: "success", details: { name: body.name, template: template.key, cpuCores: body.cpuCores, memoryMb: body.memoryMb } }, tx);
        return rows[0] as Row;
      });
    } catch (e) {
      if (isUniqueViolation(e, "environments_owner_name_uq")) throw nameTaken();
      throw e;
    }
    this.background(() => this.provision(row, template, body.startNow));
    return toEnvironment(row, template.key);
  }

  /** @internal */
  async rowFor(ownerId: string, id: string): Promise<{ row: Row; template: TemplateRow }> {
    const r = (await this.db.select({ env: environments, template: environmentTemplates }).from(environments).innerJoin(environmentTemplates, eq(environmentTemplates.id, environments.templateId)).where(and(eq(environments.id, id), eq(environments.ownerId, ownerId))).limit(1))[0];
    if (!r) throw notFound("Environment");
    return { row: r.env, template: r.template };
  }

  /** `ownerId` undefined = every owner (realtime snapshots; the first release has exactly one user). */
  async list(ownerId?: string): Promise<EnvironmentSummary[]> {
    const rows = await this.db.select({ env: environments, key: environmentTemplates.key }).from(environments).innerJoin(environmentTemplates, eq(environmentTemplates.id, environments.templateId)).where(ownerId === undefined ? undefined : eq(environments.ownerId, ownerId)).orderBy(asc(environments.createdAt), asc(environments.id));
    if (rows.length === 0) return [];
    const counts = await this.db
      .select({ originId: resources.originId, n: sql<number>`count(*)::int` })
      .from(resources)
      .where(and(inArray(resources.originKind, ["environment", "manual"]), inArray(resources.originId, rows.map((r) => r.env.id)), isNull(resources.deletedAt)))
      .groupBy(resources.originId);
    const byEnv = new Map(counts.map((c) => [c.originId ?? "", c.n]));
    return rows.map((r) => ({ ...toEnvironment(r.env, r.key), resourceCount: byEnv.get(r.env.id) ?? 0 }));
  }

  async get(ownerId: string, id: string): Promise<EnvironmentDetail> {
    const { row, template } = await this.rowFor(ownerId, id);
    const res = await this.resources.idsForEnvironment(id);
    let utilization: EnvironmentStats | null = null;
    if (row.status === "running") utilization = await this.runtime.stats(id).catch(() => null);
    const affected = await this.resources.affectedByEnvironment(id);
    return {
      ...toEnvironment(row, template.key),
      resources: res,
      utilization,
      activeExecutions: affected.executions.map((e) => ({ id: e.id, agentName: e.agentName })),
      agentsWithAccess: affected.agents,
    };
  }

  async stats(ownerId: string, id: string): Promise<EnvironmentStats> {
    const { row } = await this.rowFor(ownerId, id);
    if (row.status !== "running") throw new NexusError("RESOURCE_UNAVAILABLE", "Environment is not running", { status: 409 });
    try {
      return await this.runtime.stats(id);
    } catch (e) {
      throw runtimeDown(e);
    }
  }

  /** Utilization of a running environment without an owner check (internal; realtime publishing). */
  statsFor(id: string): Promise<EnvironmentStats> {
    return this.runtime.stats(id);
  }

  /** Container logs with the environment's own secrets (and any registered secret) redacted. */
  async logs(ownerId: string, id: string, tail: number): Promise<string[]> {
    const { row } = await this.rowFor(ownerId, id);
    if (!row.containerId) return [];
    const unregister = [row.envAgentTokenCiphertext, row.streamPasswordCiphertext, row.streamMasterTokenCiphertext].map((c) => this.redaction.registerSecret(this.crypto.decrypt({ ciphertext: c, keyVersion: row.keyVersion })));
    try {
      return (await this.runtime.logs(id, tail)).map((l) => this.redaction.redact(l));
    } catch (e) {
      throw runtimeDown(e);
    } finally {
      for (const u of unregister) u();
    }
  }

  // ---- lifecycle ------------------------------------------------------------------------------------------------

  /**
   * Conditional state change: applies only if the row is still in one of `from`, so concurrent events cannot overwrite
   * each other. Everything it implies commits in ONE transaction: the new status, the resources' availability (FR-025)
   * and, when a running environment is left, the `resource.unavailable` event of every execution that was using it.
   * `inTx` lets a caller (delete) add its own writes to that same transaction.
   * @internal
   */
  async move(id: string, from: readonly EnvironmentState[], to: EnvironmentState, reason: string | null, extra: Partial<typeof environments.$inferInsert> = {}, inTx?: (ctx: TxContext, row: Row, prevStatus: EnvironmentState) => Promise<void>): Promise<Row | undefined> {
    for (const f of from) if (!canTransitionEnvironment(f, to)) throw new Error(`illegal environment transition ${f} -> ${to}`);
    const row = await this.events.run(async (ctx) => {
      const tx = ctx.tx;
      const prev = (await tx.select().from(environments).where(eq(environments.id, id)).for("update").limit(1))[0];
      if (!prev || !from.includes(prev.status as EnvironmentState)) return undefined;
      const rows = await tx.update(environments).set({ status: to, statusReason: reason, updatedAt: new Date(), ...extra }).where(eq(environments.id, id)).returning();
      const updated = rows[0];
      if (!updated) return undefined;
      if (to === "running") {
        const tpl = (await tx.select({ manifest: environmentTemplates.manifest }).from(environmentTemplates).where(eq(environmentTemplates.id, updated.templateId)).limit(1))[0];
        if (tpl) await this.resources.registerForEnvironment(tx, { id: updated.id, ownerId: updated.ownerId }, tpl.manifest);
      } else if (prev.status === "running") {
        const ids = await this.resources.setEnvironmentStatus(tx, id, "unavailable");
        await this.loss.onResourcesLost(ctx, { environmentId: id, resourceIds: ids, reason: lossReason(to, reason) });
      }
      if (inTx) await inTx(ctx, updated, prev.status as EnvironmentState);
      return updated;
    });
    if (row) this.notify(row);
    return row;
  }

  /** @internal */
  secretsFor(row: Row): { envAgentToken: string; streamPassword: string; streamMasterToken: string } {
    const open = (c: Buffer): string => this.crypto.decrypt({ ciphertext: c, keyVersion: row.keyVersion });
    return { envAgentToken: open(row.envAgentTokenCiphertext), streamPassword: open(row.streamPasswordCiphertext), streamMasterToken: open(row.streamMasterTokenCiphertext) };
  }

  /** Creates the container if it does not exist yet (a capacity failure at create time leaves no container). */
  /** @internal */
  async ensureContainer(row: Row, template: TemplateRow): Promise<void> {
    if (row.containerId) return;
    const created = await this.runtime.createEnvironment({
      id: row.id,
      templateKey: template.key,
      cpuCores: Number(row.cpuCores),
      memoryMb: row.memoryMb,
      ...(row.resolution ? { resolution: row.resolution } : {}),
      secrets: this.secretsFor(row),
    });
    await this.db.update(environments).set({ containerId: created.containerId, networkId: created.networkId }).where(eq(environments.id, row.id));
  }

  /**
   * Parameters changed while the container existed (PATCH): replace the STOPPED container with one built from the new
   * values before it starts. Network and home volume are kept. No-op when nothing is pending.
   * @internal
   */
  async applyPendingParams(row: Row, template: TemplateRow): Promise<Row> {
    if (!row.paramsPending || !row.containerId) return row;
    const created = await this.runtime.recreateEnvironment({
      id: row.id,
      templateKey: template.key,
      cpuCores: Number(row.cpuCores),
      memoryMb: row.memoryMb,
      ...(row.resolution ? { resolution: row.resolution } : {}),
      secrets: this.secretsFor(row),
    });
    const rows = await this.db.update(environments).set({ containerId: created.containerId, networkId: created.networkId, paramsPending: false, updatedAt: new Date() }).where(eq(environments.id, row.id)).returning();
    return rows[0] ?? row;
  }

  /** @internal */
  setEndpoints(id: string, eps: EnvEndpoints | undefined): void {
    if (eps) this.endpoints.set(id, eps);
    else this.endpoints.delete(id);
  }

  private async provision(row: Row, template: TemplateRow, startNow: boolean): Promise<void> {
    try {
      await this.ensureContainer(row, template);
      if (!startNow) {
        await this.move(row.id, ["creating"], "stopped", null);
        return;
      }
      this.endpoints.set(row.id, await this.runtime.start(row.id));
      await this.move(row.id, ["creating"], "running", null, { lastStartedAt: new Date() });
    } catch (e) {
      this.endpoints.delete(row.id);
      await this.move(row.id, ["creating"], "failed", failureReason(e));
    }
  }

  async start(ownerId: string, id: string): Promise<Environment> {
    const { row, template } = await this.rowFor(ownerId, id);
    if (row.status !== "stopped" && row.status !== "failed") throw invalidState(id, row.status, "start");
    const moved = await this.move(id, ["stopped", "failed"], "starting", null);
    if (!moved) throw invalidState(id, "changing", "start");
    await this.audit.record({ actorKind: "user", actorId: ownerId, action: "environment.started", targetKind: "environment", targetId: id, outcome: "success" });
    this.background(async () => {
      try {
        const fresh = await this.applyPendingParams(moved, template);
        await this.ensureContainer(fresh, template);
        try {
          this.endpoints.set(id, await this.runtime.start(id));
        } catch (e) {
          // The row remembers a container Docker no longer has (removed by hand, pruned, image rebuilt): make a new one instead of staying failed forever.
          if (!(e instanceof RuntimeClientError) || e.code !== "NOT_FOUND") throw e;
          const created = await this.runtime.recreateEnvironment({
            id,
            templateKey: template.key,
            cpuCores: Number(fresh.cpuCores),
            memoryMb: fresh.memoryMb,
            ...(fresh.resolution ? { resolution: fresh.resolution } : {}),
            secrets: this.secretsFor(fresh),
          });
          await this.db.update(environments).set({ containerId: created.containerId, networkId: created.networkId }).where(eq(environments.id, id));
          this.endpoints.set(id, await this.runtime.start(id));
        }
        await this.move(id, ["starting"], "running", null, { lastStartedAt: new Date() });
      } catch (e) {
        this.endpoints.delete(id);
        await this.move(id, ["starting"], "failed", failureReason(e));
      }
    });
    return toEnvironment(moved, template.key);
  }

  /** The state change itself; the confirmation flow around it lives in `EnvironmentLifecycleService`. */
  async stop(ownerId: string, id: string, details?: Record<string, unknown>): Promise<Environment> {
    const { row, template } = await this.rowFor(ownerId, id);
    if (row.status !== "running") throw invalidState(id, row.status, "stop");
    const moved = await this.move(id, ["running"], "stopping", null);
    if (!moved) throw invalidState(id, "changing", "stop");
    await this.audit.record({ actorKind: "user", actorId: ownerId, action: "environment.stopped", targetKind: "environment", targetId: id, outcome: "success", ...(details ? { details } : {}) });
    this.background(async () => {
      try {
        await this.runtime.stop(id);
        this.endpoints.delete(id);
        await this.move(id, ["stopping"], "stopped", null);
      } catch (e) {
        // `stopping` only leads to `stopped`; the next reconcile settles it from the container's real state.
        await this.db.update(environments).set({ statusReason: failureReason(e), updatedAt: new Date() }).where(and(eq(environments.id, id), eq(environments.status, "stopping")));
      }
    });
    return toEnvironment(moved, template.key);
  }

  /** Where the env-agent and the Selkies endpoint of a running environment are (never exposed to the browser). */
  async endpointsFor(id: string): Promise<EnvEndpoints> {
    const cached = this.endpoints.get(id);
    if (cached) return cached;
    const row = (await this.db.select({ status: environments.status }).from(environments).where(eq(environments.id, id)).limit(1))[0];
    if (row?.status !== "running") throw new NexusError("RESOURCE_UNAVAILABLE", "Environment is not running", { status: 409 });
    try {
      // `start` on a running container only re-resolves the endpoints (idempotent in the runtime).
      const eps = await this.runtime.start(id);
      this.endpoints.set(id, eps);
      return eps;
    } catch (e) {
      throw runtimeDown(e);
    }
  }

  /** What the stream proxy needs for a RUNNING environment of this owner. Secrets stay inside the control plane. */
  async streamAccess(ownerId: string, id: string): Promise<{ streamUrl: string; password: string; masterToken: string; generation: string; desktopResourceId: string | null }> {
    const { row } = await this.rowFor(ownerId, id);
    if (row.status !== "running") throw new NexusError("RESOURCE_UNAVAILABLE", "Environment is not running", { status: 409 });
    const eps = await this.endpointsFor(id);
    const secrets = this.secretsFor(row);
    const desktop = (await this.resources.idsForEnvironment(id)).find((r) => r.type === "desktop");
    return { streamUrl: eps.streamUrl, password: secrets.streamPassword, masterToken: secrets.streamMasterToken, generation: `${row.lastStartedAt?.toISOString() ?? ""}|${eps.streamUrl}`, desktopResourceId: desktop?.id ?? null };
  }

  /** The decrypted env-agent token, for resource adapters. Callers must not log it. */
  async agentToken(id: string): Promise<string> {
    const row = (await this.db.select().from(environments).where(eq(environments.id, id)).limit(1))[0];
    if (!row) throw notFound("Environment");
    return this.secretsFor(row).envAgentToken;
  }

  // ---- runtime events and reconciliation --------------------------------------------------------------------------

  async handleRuntimeEvent(e: EnvRuntimeEvent): Promise<void> {
    if (e.kind === "image_progress") {
      const key = typeof e.detail?.["templateKey"] === "string" ? e.detail["templateKey"] : undefined;
      const status = e.detail?.["status"];
      if (!key || (status !== "building" && status !== "ready" && status !== "failed")) return;
      const line = typeof e.detail?.["line"] === "string" ? e.detail["line"] : undefined;
      if (!line) {
        const digest = typeof e.detail?.["digest"] === "string" ? e.detail["digest"] : undefined;
        const error = typeof e.detail?.["error"] === "string" ? e.detail["error"] : undefined;
        await this.applyImage(key, status, digest, error).catch(() => undefined);
      }
      for (const l of this.imageListeners) l({ templateKey: key, imageStatus: status, ...(line ? { line } : {}) });
      return;
    }
    if (!e.environmentId) return;
    if (e.kind === "died" || e.kind === "oom" || e.kind === "health_failed") {
      const reason = e.kind === "oom" ? "The environment ran out of memory and was stopped" : e.kind === "died" ? "The environment container exited unexpectedly" : "The environment did not become healthy";
      await this.move(e.environmentId, ["running", "starting", "restarting"], "failed", reason).catch(() => undefined);
    }
  }

  /** After (re)connecting to the runtime: environments the DB believes are running but whose container is gone become `failed`. */
  async reconcile(): Promise<void> {
    const rows = await this.db.select({ id: environments.id, status: environments.status }).from(environments).where(inArray(environments.status, ["running", "stopping", "deleting"]));
    for (const r of rows) {
      if (r.status === "deleting") {
        // a delete that was interrupted (runtime down, restart): finish removing the container, then the row
        await this.finishDelete(r.id).catch(() => undefined);
        continue;
      }
      const s = await this.runtime.status(r.id).catch(() => undefined);
      if (!s) continue;
      if (r.status === "running" && s.state !== "running") await this.move(r.id, ["running"], "failed", s.oomKilled ? "The environment ran out of memory and was stopped" : "The environment container is not running");
      else if (r.status === "stopping" && s.state !== "running") await this.move(r.id, ["stopping"], "stopped", null);
    }
  }

  /**
   * Last step of a delete: the runtime removes container, network and volume, then the row goes. If the runtime is down
   * the row stays `deleting` (visible, with the reason) and `reconcile` retries it when the runtime is back.
   * @internal
   */
  async finishDelete(id: string): Promise<void> {
    const row = (await this.db.select().from(environments).where(eq(environments.id, id)).limit(1))[0];
    if (!row || row.status !== "deleting") return;
    try {
      await this.runtime.remove(id);
    } catch (e) {
      await this.db.update(environments).set({ statusReason: `Removal is pending: ${failureReason(e)}`, updatedAt: new Date() }).where(and(eq(environments.id, id), eq(environments.status, "deleting")));
      throw e;
    }
    this.endpoints.delete(id);
    await this.db.delete(environments).where(and(eq(environments.id, id), eq(environments.status, "deleting")));
    this.notifyRemoved({ environmentId: id, ownerId: row.ownerId });
  }
}
