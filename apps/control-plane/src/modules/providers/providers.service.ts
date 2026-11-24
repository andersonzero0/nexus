import { Inject, Injectable } from "@nestjs/common";
import {
  isLoopbackUrl,
  type ModelCatalogEntry,
  type ModelProviderRegistry,
  type ModelProviderSpec,
  type PricingPatch,
  type VisionPatch,
  type ProviderCreate,
  type ProviderCredential,
  type ProviderDeleteResult,
  type ProviderPatch,
} from "@nexus/contracts";
import { uuidv7 } from "@nexus/domain";
import { and, eq } from "drizzle-orm";
import { NexusError, notFound } from "../../common/errors.js";
import { isUniqueViolation } from "../../common/pg-errors.js";
import { DATABASE, type Database, type DbOrTx } from "../../infra/db/client.js";
import { CRYPTO, type CryptoService } from "../../infra/crypto/crypto.service.js";
import { providerCredentials } from "../../infra/db/schema/index.js";
import { RedactionService } from "../../infra/redaction/redaction.module.js";
import { AgentStatusService } from "../agents/agent-status.service.js";
import { AuditService } from "../audit/audit.service.js";
import { ModelCatalogService } from "./model-catalog.service.js";
import type { ProviderVerifier } from "./verifiers/verifier.js";

export const MODEL_PROVIDER_REGISTRY = Symbol("NEXUS_MODEL_PROVIDER_REGISTRY");
export const PROVIDER_VERIFIERS = Symbol("NEXUS_PROVIDER_VERIFIERS");

type Row = typeof providerCredentials.$inferSelect;

export const toProviderDto = (r: Row): ProviderCredential => ({
  id: r.id,
  kind: r.kind,
  label: r.label,
  baseUrl: r.baseUrl,
  secretHint: r.secretHint,
  status: r.status as ProviderCredential["status"],
  statusReason: r.statusReason,
  sendsDataExternally: r.sendsDataExternally,
  lastVerifiedAt: r.lastVerifiedAt ? r.lastVerifiedAt.toISOString() : null,
});

/** Last 4 characters only; secrets shorter than 8 characters reveal nothing (FR-007). */
export const secretHintOf = (secret: string): string | null => (secret.length >= 8 ? secret.slice(-4) : null);

export interface DecryptedCredential {
  readonly kind: string;
  readonly baseUrl: string | null;
  readonly apiKey: string | null;
}

@Injectable()
export class ProvidersService {
  /** executionId → redactor unregister functions for secrets decrypted for that execution. */
  private readonly leased = new Map<string, Array<() => void>>();

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CRYPTO) private readonly crypto: CryptoService,
    @Inject(MODEL_PROVIDER_REGISTRY) private readonly registry: ModelProviderRegistry,
    @Inject(PROVIDER_VERIFIERS) private readonly verifiers: readonly ProviderVerifier[],
    @Inject(RedactionService) private readonly redaction: RedactionService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ModelCatalogService) private readonly catalog: ModelCatalogService,
    @Inject(AgentStatusService) private readonly agentStatus: AgentStatusService,
  ) {}

  async list(ownerId: string): Promise<ProviderCredential[]> {
    const rows = await this.db.select().from(providerCredentials).where(eq(providerCredentials.ownerId, ownerId)).orderBy(providerCredentials.label);
    return rows.map(toProviderDto);
  }

  async get(ownerId: string, id: string): Promise<ProviderCredential> {
    return toProviderDto(await this.getRow(ownerId, id));
  }

  private async getRow(ownerId: string, id: string, db: DbOrTx = this.db): Promise<Row> {
    const row = (await db.select().from(providerCredentials).where(and(eq(providerCredentials.id, id), eq(providerCredentials.ownerId, ownerId))).limit(1))[0];
    if (!row) throw notFound("Provider credential");
    return row;
  }

  private specOf(kind: string): ModelProviderSpec {
    const spec = this.registry.get(kind);
    if (!spec) {
      throw new NexusError("VALIDATION_FAILED", `Unknown provider kind "${kind}"`, {
        issues: [{ path: ["kind"], message: `must be one of: ${this.registry.kinds().join(", ")}` }],
      });
    }
    return spec;
  }

  private validateShape(spec: ModelProviderSpec, baseUrl: string | null, secret: string | null): void {
    if (spec.baseUrlRequired && !baseUrl) throw new NexusError("VALIDATION_FAILED", "baseUrl is required for this provider", { issues: [{ path: ["baseUrl"], message: "required" }] });
    if (spec.secretRequired && !secret) throw new NexusError("VALIDATION_FAILED", "secret is required for this provider", { issues: [{ path: ["secret"], message: "required" }] });
  }

  async create(ownerId: string, input: ProviderCreate): Promise<ProviderCredential> {
    const spec = this.specOf(input.kind);
    const baseUrl = input.baseUrl ?? null;
    this.validateShape(spec, baseUrl, input.secret ?? null);
    const sealed = input.secret ? this.crypto.encrypt(input.secret) : null;
    const id = uuidv7();
    try {
      await this.db.transaction(async (tx) => {
        await tx.insert(providerCredentials).values({
          id,
          ownerId,
          kind: input.kind,
          label: input.label,
          baseUrl,
          secretCiphertext: sealed?.ciphertext ?? null,
          keyVersion: sealed?.keyVersion ?? null,
          secretHint: input.secret ? secretHintOf(input.secret) : null,
          sendsDataExternally: spec.sendsDataExternally(baseUrl),
        });
        await this.audit.record({ actorKind: "user", actorId: ownerId, action: "credential.created", targetKind: "provider_credential", targetId: id, outcome: "success", details: { kind: input.kind, label: input.label, sendsDataExternally: spec.sendsDataExternally(baseUrl) } }, tx);
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw labelTaken();
      throw e;
    }
    return this.verify(ownerId, id);
  }

  async patch(ownerId: string, id: string, patch: ProviderPatch): Promise<ProviderCredential> {
    const row = await this.getRow(ownerId, id);
    const spec = this.specOf(row.kind);
    const baseUrl = patch.baseUrl !== undefined ? patch.baseUrl : row.baseUrl;
    this.validateShape(spec, baseUrl, patch.secret ?? (row.secretCiphertext ? "(stored)" : null));
    const set: Partial<typeof providerCredentials.$inferInsert> = { updatedAt: new Date() };
    if (patch.label !== undefined) set.label = patch.label;
    if (patch.baseUrl !== undefined) {
      set.baseUrl = patch.baseUrl;
      set.sendsDataExternally = spec.sendsDataExternally(patch.baseUrl);
    }
    if (patch.secret !== undefined) {
      const sealed = this.crypto.encrypt(patch.secret);
      set.secretCiphertext = sealed.ciphertext;
      set.keyVersion = sealed.keyVersion;
      set.secretHint = secretHintOf(patch.secret);
    }
    const changesConnection = patch.baseUrl !== undefined || patch.secret !== undefined;
    if (changesConnection) {
      set.status = "unverified";
      set.statusReason = null;
    }
    try {
      await this.db.transaction(async (tx) => {
        await tx.update(providerCredentials).set(set).where(eq(providerCredentials.id, id));
        await this.audit.record({ actorKind: "user", actorId: ownerId, action: "credential.updated", targetKind: "provider_credential", targetId: id, outcome: "success", details: { changed: Object.keys(patch), secretChanged: patch.secret !== undefined } }, tx);
        await this.agentStatus.reevaluate((await this.agentStatus.agentsUsingCredential(id, tx)).map((a) => a.id), tx);
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw labelTaken();
      throw e;
    }
    return changesConnection ? this.verify(ownerId, id) : this.get(ownerId, id);
  }

  async delete(ownerId: string, id: string): Promise<ProviderDeleteResult> {
    const row = await this.getRow(ownerId, id);
    return this.db.transaction(async (tx) => {
      const affected = await this.agentStatus.agentsUsingCredential(id, tx);
      await tx.delete(providerCredentials).where(eq(providerCredentials.id, id));
      await this.agentStatus.reevaluate(affected.map((a) => a.id), tx);
      await this.audit.record({ actorKind: "user", actorId: ownerId, action: "credential.deleted", targetKind: "provider_credential", targetId: id, outcome: "success", details: { kind: row.kind, label: row.label, affectedAgents: affected.map((a) => a.id) } }, tx);
      return { affectedAgents: affected };
    });
  }

  /** Checks the credential against the provider, stores the result and refreshes the model catalog (FR-010). */
  async verify(ownerId: string, id: string): Promise<ProviderCredential> {
    const row = await this.getRow(ownerId, id);
    const verifier = this.verifiers.find((v) => v.kind === row.kind);
    const secret = row.secretCiphertext && row.keyVersion !== null ? this.crypto.decrypt({ ciphertext: row.secretCiphertext, keyVersion: row.keyVersion }) : null;
    const release = secret ? this.redaction.registerSecret(secret) : undefined;
    try {
      const result = verifier ? await verifier.verify({ baseUrl: row.baseUrl, secret }) : { ok: false, reason: `no verifier for provider kind "${row.kind}"`, models: [] };
      const reason = result.reason ? this.redaction.redact(result.reason) : null;
      await this.db.transaction(async (tx) => {
        await tx
          .update(providerCredentials)
          .set({ status: result.ok ? "valid" : "invalid", statusReason: result.ok ? null : reason, lastVerifiedAt: new Date(), updatedAt: new Date() })
          .where(eq(providerCredentials.id, id));
        if (result.ok) await this.catalog.applyDiscovery(id, row.kind, result.models, tx);
        else await this.catalog.markAllUnavailable(id, tx);
        await this.agentStatus.reevaluate((await this.agentStatus.agentsUsingCredential(id, tx)).map((a) => a.id), tx);
        await this.audit.record({ actorKind: "user", actorId: ownerId, action: "credential.verified", targetKind: "provider_credential", targetId: id, outcome: result.ok ? "success" : "failed", details: { status: result.ok ? "valid" : "invalid", reason, models: result.models.length } }, tx);
      });
    } finally {
      release?.();
    }
    return this.get(ownerId, id);
  }

  /**
   * Spec 003 (R10): re-reads the models' effective context windows (Ollama's `num_ctx` changes when a model is reloaded) without
   * touching the credential's status, its audit trail or any price. Best effort: a failed probe leaves the catalog as it was.
   */
  async refreshWindows(credentialId: string): Promise<void> {
    const row = (await this.db.select().from(providerCredentials).where(eq(providerCredentials.id, credentialId)).limit(1))[0];
    if (!row || row.kind !== "openai_compatible") return;
    const verifier = this.verifiers.find((v) => v.kind === row.kind);
    if (!verifier) return;
    const secret = row.secretCiphertext && row.keyVersion !== null ? this.crypto.decrypt({ ciphertext: row.secretCiphertext, keyVersion: row.keyVersion }) : null;
    const release = secret ? this.redaction.registerSecret(secret) : undefined;
    try {
      const result = await verifier.verify({ baseUrl: row.baseUrl, secret });
      if (result.ok) await this.catalog.applyDiscovery(credentialId, row.kind, result.models);
    } finally {
      release?.();
    }
  }

  async models(ownerId: string, id: string, refresh: boolean): Promise<ModelCatalogEntry[]> {
    await this.getRow(ownerId, id);
    if (refresh) await this.verify(ownerId, id);
    return this.catalog.list(id);
  }

  patchPricing(ownerId: string, id: string, modelId: string, patch: PricingPatch): Promise<ModelCatalogEntry> {
    return this.catalog.patchPricing(ownerId, id, modelId, patch);
  }

  patchVision(ownerId: string, id: string, modelId: string, patch: VisionPatch): Promise<ModelCatalogEntry> {
    return this.catalog.patchVision(ownerId, id, modelId, patch);
  }

  /**
   * Decrypts a credential for one execution (claim). The plaintext is registered with the redactor until
   * `releaseExecutionSecrets` and every use is audited (credential use/decryption, Principle I).
   */
  async decryptForExecution(credentialId: string, ctx: { executionId: string; agentId: string; ownerId: string }): Promise<DecryptedCredential> {
    const row = (await this.db.select().from(providerCredentials).where(eq(providerCredentials.id, credentialId)).limit(1))[0];
    if (!row) throw notFound("Provider credential");
    let apiKey: string | null = null;
    if (row.secretCiphertext && row.keyVersion !== null) {
      apiKey = this.crypto.decrypt({ ciphertext: row.secretCiphertext, keyVersion: row.keyVersion });
      const release = this.redaction.registerSecret(apiKey);
      const list = this.leased.get(ctx.executionId) ?? [];
      list.push(release);
      this.leased.set(ctx.executionId, list);
    }
    await this.audit.record({
      actorKind: "platform",
      actorId: null,
      action: "credential.used",
      targetKind: "provider_credential",
      targetId: credentialId,
      executionId: ctx.executionId,
      outcome: "success",
      details: { decrypted: apiKey !== null, agentId: ctx.agentId, kind: row.kind, sendsDataExternally: row.sendsDataExternally },
    });
    return { kind: row.kind, baseUrl: row.baseUrl, apiKey };
  }

  /**
   * Decrypts a credential for one prompt Test (spec 004, FR-021). The plaintext is registered with the redactor until
   * `releasePromptTestSecrets`; the use is audited as `provider.credential_used` with the test id (never the key).
   */
  async decryptForPromptTest(ownerId: string, credentialId: string, promptTestId: string): Promise<DecryptedCredential> {
    const row = (await this.db.select().from(providerCredentials).where(and(eq(providerCredentials.id, credentialId), eq(providerCredentials.ownerId, ownerId))).limit(1))[0];
    if (!row) throw notFound("Provider credential");
    let apiKey: string | null = null;
    if (row.secretCiphertext && row.keyVersion !== null) {
      apiKey = this.crypto.decrypt({ ciphertext: row.secretCiphertext, keyVersion: row.keyVersion });
      const release = this.redaction.registerSecret(apiKey);
      const list = this.leased.get(promptTestId) ?? [];
      list.push(release);
      this.leased.set(promptTestId, list);
    }
    await this.audit.record({
      actorKind: "platform", actorId: null, action: "provider.credential_used", targetKind: "provider_credential", targetId: credentialId, outcome: "success",
      details: { promptTestId, decrypted: apiKey !== null, kind: row.kind, sendsDataExternally: row.sendsDataExternally },
    });
    return { kind: row.kind, baseUrl: row.baseUrl, apiKey };
  }

  releasePromptTestSecrets(promptTestId: string): void {
    this.releaseExecutionSecrets(promptTestId);
  }

  releaseExecutionSecrets(executionId: string): void {
    for (const release of this.leased.get(executionId) ?? []) release();
    this.leased.delete(executionId);
  }

  isLoopback(url: string): boolean {
    return isLoopbackUrl(url);
  }
}

const labelTaken = (): NexusError =>
  new NexusError("VALIDATION_FAILED", "A provider credential with this label already exists", { status: 409, issues: [{ path: ["label"], message: "already in use" }] });
