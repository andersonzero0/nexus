import { Inject, Injectable } from "@nestjs/common";
import { USAGE_NOTE_MAX, mcpToolKey, type Integration, type IntegrationCreate, type IntegrationDetail, type IntegrationPatch, type IntegrationRevokeResult, type IntegrationStatus, type IntegrationTool, type IntegrationToolPatch } from "@nexus/contracts";
import { deriveIntegrationLine, sanitizeServerText, uuidv7 } from "@nexus/domain";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { NexusError, notFound, validationFailed } from "../../common/errors.js";
import { isUniqueViolation } from "../../common/pg-errors.js";
import { CRYPTO, type CryptoService } from "../../infra/crypto/crypto.service.js";
import { DATABASE, type Database, type DbOrTx } from "../../infra/db/client.js";
import { agents, approvalPolicies, integrations, permissionGrants, resources, tools } from "../../infra/db/schema/index.js";
import { RedactionService } from "../../infra/redaction/redaction.module.js";
import { AuditService } from "../audit/audit.service.js";
import { ResourceLossService } from "../environments/event-sync.service.js";
import { EventWriterService } from "../executions/event-writer.service.js";
import { RevocationService } from "../permissions/revocation.service.js";
import { RealtimeService } from "../realtime/realtime.service.js";
import { ResourcesService } from "../resources/resources.service.js";
import { McpSessions, type DiscoveredTool } from "./mcp-sessions.service.js";
import { McpUnreachableError } from "./mcp.port.js";

type Row = typeof integrations.$inferSelect;
type ToolRow = typeof tools.$inferSelect;

/** integration status → the status of the `mcp_server` resource that mirrors it */
const RESOURCE_STATUS: Readonly<Record<IntegrationStatus, string>> = { connected: "available", disconnected: "disconnected", unauthorized: "unauthorized", error: "unavailable" };

const MAX_TOOLS = 200;
const MAX_DESCRIPTION = 2000;
const MAX_SCHEMA_BYTES = 64 * 1024;
const NAME_OK = /^[A-Za-z0-9_.:-]{1,128}$/;
/** C0 control characters except tab/newline: a description is shown to people and a model, never a terminal. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

const bounded = (schema: Record<string, unknown> | undefined): Record<string, unknown> | undefined => {
  if (schema === undefined) return undefined;
  return JSON.stringify(schema).length <= MAX_SCHEMA_BYTES ? schema : undefined;
};

/**
 * MCP integrations (US9, FR-057..FR-059). Registering one creates its `mcp_server` resource and one `tools` row per
 * discovered tool — all ENABLED but NOT GRANTED (default deny: nothing is usable until the user grants it per agent).
 * Whatever the server says about itself (names, descriptions, schemas) is untrusted: it is bounded and sanitized before it
 * is stored and it never grants anything. Deleting the integration revokes and removes everything that came with it.
 */
@Injectable()
export class IntegrationsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CRYPTO) private readonly crypto: CryptoService,
    @Inject(RedactionService) private readonly redaction: RedactionService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(EventWriterService) private readonly events: EventWriterService,
    @Inject(ResourcesService) private readonly resources: ResourcesService,
    @Inject(ResourceLossService) private readonly loss: ResourceLossService,
    @Inject(RevocationService) private readonly revocation: RevocationService,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
    @Inject(McpSessions) private readonly sessions: McpSessions,
  ) {
    this.sessions.statusSink = (id, status, reason) => this.setStatus(id, status, reason);
  }

  // ---- status ----------------------------------------------------------------------------------------------

  /** Mirrors what a call or ping learned onto the integration and its resource; publishes only real changes. */
  async setStatus(id: string, status: IntegrationStatus, reason: string | null): Promise<void> {
    try {
      const now = new Date();
      const changed = await this.db
        .update(integrations)
        .set({ status, statusReason: reason, lastCheckedAt: now, updatedAt: now })
        .where(and(eq(integrations.id, id), sql`(${integrations.status} <> ${status} OR ${integrations.statusReason} IS DISTINCT FROM ${reason})`))
        .returning({ id: integrations.id });
      await this.db.update(integrations).set({ lastCheckedAt: now }).where(eq(integrations.id, id));
      if (changed.length === 0) return;
      const moved = await this.db.update(resources).set({ status: RESOURCE_STATUS[status], updatedAt: now }).where(and(eq(resources.originKind, "integration"), eq(resources.originId, id), isNull(resources.deletedAt))).returning({ id: resources.id });
      for (const m of moved) {
        const resource = await this.resources.summaryFor(m.id);
        if (resource) this.realtime.publish("resources", { type: "resource.changed", resource });
      }
    } catch {
      // a status mirror must never break the call that reported it
    }
  }

  // ---- views -----------------------------------------------------------------------------------------------

  private toDto(r: Row, toolCount: number, resourceId: string | null, usageNote: string | null = null): Integration {
    return {
      id: r.id,
      name: r.name,
      kind: r.kind as Integration["kind"],
      url: r.url,
      status: r.status as IntegrationStatus,
      statusReason: r.statusReason,
      hasAuth: r.authCiphertext !== null,
      toolCount,
      resourceId,
      lastCheckedAt: r.lastCheckedAt?.toISOString() ?? null,
      usageNote,
      createdAt: r.createdAt.toISOString(),
    };
  }

  private async noteOf(resourceId: string | null, db: DbOrTx = this.db): Promise<string | null> {
    if (!resourceId) return null;
    return (await db.select({ note: resources.usageNote }).from(resources).where(eq(resources.id, resourceId)).limit(1))[0]?.note ?? null;
  }

  private async resourceIdOf(id: string, db: DbOrTx = this.db): Promise<string | null> {
    const r = (await db.select({ id: resources.id }).from(resources).where(and(eq(resources.originKind, "integration"), eq(resources.originId, id), isNull(resources.deletedAt))).limit(1))[0];
    return r?.id ?? null;
  }

  private async owned(ownerId: string, id: string): Promise<Row> {
    const row = (await this.db.select().from(integrations).where(and(eq(integrations.id, id), eq(integrations.ownerId, ownerId))).limit(1))[0];
    if (!row) throw notFound("Integration");
    return row;
  }

  async list(ownerId: string): Promise<Integration[]> {
    const rows = await this.db.select().from(integrations).where(eq(integrations.ownerId, ownerId)).orderBy(asc(integrations.createdAt), asc(integrations.id));
    const counts = await this.db.select({ id: tools.integrationId, n: sql<number>`count(*)::int` }).from(tools).where(inArray(tools.integrationId, rows.map((r) => r.id).concat(["00000000-0000-0000-0000-000000000000"]))).groupBy(tools.integrationId);
    const byId = new Map(counts.map((c) => [c.id, c.n]));
    return Promise.all(rows.map(async (r) => { const rid = await this.resourceIdOf(r.id); return this.toDto(r, byId.get(r.id) ?? 0, rid, await this.noteOf(rid)); }));
  }

  async get(ownerId: string, id: string): Promise<IntegrationDetail> {
    const row = await this.owned(ownerId, id);
    const toolRows = await this.db.select().from(tools).where(eq(tools.integrationId, id)).orderBy(asc(tools.key));
    const ids = toolRows.map((t) => t.id);
    const grants = ids.length === 0 ? [] : await this.db.select({ toolId: permissionGrants.toolId, grantId: permissionGrants.id, agentId: agents.id, agentName: agents.name }).from(permissionGrants).innerJoin(agents, eq(agents.id, permissionGrants.agentId)).where(and(inArray(permissionGrants.toolId, ids), isNull(permissionGrants.revokedAt), isNull(agents.deletedAt))).orderBy(asc(agents.name));
    const policies = ids.length === 0 ? [] : await this.db.select({ toolId: approvalPolicies.toolId, requiresApproval: approvalPolicies.requiresApproval }).from(approvalPolicies).where(and(eq(approvalPolicies.ownerId, ownerId), inArray(approvalPolicies.toolId, ids)));
    const detail: IntegrationTool[] = toolRows.map((t) => ({
      id: t.id,
      key: t.key,
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
      outputSchema: t.outputSchema ?? null,
      enabled: t.enabled,
      requiresApproval: policies.find((p) => p.toolId === t.id)?.requiresApproval ?? false,
      grantedAgents: grants.filter((g) => g.toolId === t.id).map((g) => ({ id: g.agentId, name: g.agentName, grantId: g.grantId })),
    }));
    const rid = await this.resourceIdOf(id);
    return {
      ...this.toDto(row, toolRows.length, rid, await this.noteOf(rid)),
      tools: detail,
      selfDescription: { serverInstructions: row.serverInstructions, derivedLine: row.derivedDescription, useServerDescription: row.useServerDescription, describedAt: row.describedAt?.toISOString() ?? null },
    };
  }

  // ---- discovery -------------------------------------------------------------------------------------------

  /** Upserts one `tools` row per discovered tool (new ones enabled, never granted); the user's enabled/disabled choice survives a refresh. */
  private async store(integration: Row, discovered: readonly DiscoveredTool[]): Promise<{ added: number; skipped: number }> {
    let added = 0;
    let skipped = 0;
    const seen = new Set<string>();
    for (const t of discovered.slice(0, MAX_TOOLS)) {
      if (!NAME_OK.test(t.name) || seen.has(t.name)) {
        skipped++;
        continue;
      }
      seen.add(t.name);
      const key = mcpToolKey(integration.id, t.name);
      const inputSchema = bounded(t.inputSchema) ?? { type: "object" };
      const description = (t.description ?? "").replace(CONTROL, "").slice(0, MAX_DESCRIPTION);
      const existed = (await this.db.select({ id: tools.id }).from(tools).where(eq(tools.key, key)).limit(1)).length > 0;
      const outputSchema = bounded(t.outputSchema) ?? null;
      await this.db
        .insert(tools)
        .values({ id: uuidv7(), key, name: t.name, description, kind: "mcp", resourceType: "mcp_server", capabilityKey: "mcp.invoke", integrationId: integration.id, inputSchema, outputSchema, sensitiveParams: [], safeToRetry: t.idempotentHint === true || t.readOnlyHint === true, producesVisual: false, enabled: true })
        .onConflictDoUpdate({ target: tools.key, set: { name: t.name, description, inputSchema, outputSchema, safeToRetry: t.idempotentHint === true || t.readOnlyHint === true } });
      if (!existed) added++;
    }
    // tools the server no longer offers stay (their grants and history are intact) but can no longer run
    const gone = (await this.db.select({ id: tools.id, key: tools.key }).from(tools).where(eq(tools.integrationId, integration.id))).filter((t) => ![...seen].some((n) => mcpToolKey(integration.id, n) === t.key));
    if (gone.length > 0) await this.db.update(tools).set({ enabled: false }).where(inArray(tools.id, gone.map((g) => g.id)));
    return { added, skipped };
  }

  /**
   * Spec 004 (FR-025): keeps what the server says about itself. Instructions are untrusted: sanitized, redacted and bounded (≤ 4,000)
   * before storage; the one-line description is derived without a model and quoted on the card. It never grants anything.
   */
  private async describe(integrationId: string, rawInstructions: string | undefined, toolDescriptions: readonly string[]): Promise<void> {
    const instructions = rawInstructions === undefined ? null : this.redaction.redact(sanitizeServerText(rawInstructions)) || null;
    const derived = deriveIntegrationLine(instructions, toolDescriptions.map((d) => this.redaction.redact(sanitizeServerText(d, 400))));
    await this.db.update(integrations).set({ serverInstructions: instructions, derivedDescription: derived === null ? null : this.redaction.redact(derived), describedAt: new Date() }).where(eq(integrations.id, integrationId));
  }

  /** `PATCH /integrations/:id` (FR-024/026): the "use the server's description" switch and the owner's note. */
  async patch(ownerId: string, id: string, body: IntegrationPatch): Promise<IntegrationDetail> {
    const row = await this.owned(ownerId, id);
    const resourceId = await this.resourceIdOf(id);
    let note: string | null | undefined;
    if (body.usageNote !== undefined) {
      const cleaned = body.usageNote === null ? "" : this.redaction.redact(body.usageNote.trim());
      if (cleaned.length > USAGE_NOTE_MAX) throw new NexusError("NOTE_TOO_LONG", `A note can have at most ${String(USAGE_NOTE_MAX)} characters`, { context: { max: USAGE_NOTE_MAX } });
      note = cleaned === "" ? null : cleaned;
    }
    await this.db.transaction(async (tx) => {
      if (body.useServerDescription !== undefined && body.useServerDescription !== row.useServerDescription) {
        await tx.update(integrations).set({ useServerDescription: body.useServerDescription, updatedAt: new Date() }).where(eq(integrations.id, id));
        await this.audit.record({ actorKind: "user", actorId: ownerId, action: "integration.description_switched", targetKind: "integration", targetId: id, outcome: "success", details: { integrationId: id, useServerDescription: body.useServerDescription } }, tx);
      }
      if (note !== undefined && resourceId) {
        const before = await this.noteOf(resourceId, tx);
        if (before !== note) {
          await tx.update(resources).set({ usageNote: note, updatedAt: new Date() }).where(eq(resources.id, resourceId));
          await this.audit.record({ actorKind: "user", actorId: ownerId, action: "resource.usage_note_changed", targetKind: "resource", targetId: resourceId, outcome: "success", details: { resourceId, integrationId: id, cleared: note === null } }, tx);
        }
      }
    });
    return this.get(ownerId, id);
  }

  private async discoverInto(row: Row, ownerId: string, action: string): Promise<void> {
    try {
      const found = await this.sessions.discover(row.id);
      const r = await this.store(row, found);
      await this.describe(row.id, this.sessions.instructionsOf(row.id), found.map((t) => t.description ?? ""));
      await this.audit.record({ actorKind: "user", actorId: ownerId, action, targetKind: "integration", targetId: row.id, outcome: "success", details: { name: row.name, discovered: found.length, added: r.added, skipped: r.skipped } });
    } catch (e) {
      if (!(e instanceof McpUnreachableError)) throw e;
      await this.audit.record({ actorKind: "user", actorId: ownerId, action, targetKind: "integration", targetId: row.id, outcome: "failed", details: { name: row.name, reason: e.reason } });
    }
  }

  // ---- registration ----------------------------------------------------------------------------------------

  /** `POST /integrations`: always creates the integration; an unreachable server is reported in its status, not refused. */
  async create(ownerId: string, body: IntegrationCreate): Promise<IntegrationDetail> {
    const id = uuidv7();
    const sealed = body.authSecret ? this.crypto.encrypt(body.authSecret) : null;
    if (body.authSecret) this.redaction.registerSecret(body.authSecret);
    try {
      await this.db.transaction(async (tx) => {
        await tx.insert(integrations).values({ id, ownerId, name: body.name, kind: body.kind, url: body.url, authCiphertext: sealed?.ciphertext ?? null, keyVersion: sealed?.keyVersion ?? null, status: "disconnected" });
        await tx.insert(resources).values({ id: uuidv7(), ownerId, type: "mcp_server", originKind: "integration", originId: id, name: body.name, status: "disconnected", exclusive: false, capabilities: ["mcp.invoke"], config: { integrationId: id } });
        await this.audit.record({ actorKind: "user", actorId: ownerId, action: "integration.registered", targetKind: "integration", targetId: id, outcome: "success", details: { name: body.name, kind: body.kind, url: body.url, hasAuth: sealed !== null } }, tx);
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw validationFailed([{ path: ["name"], message: "an integration with this name already exists" }]);
      throw e;
    }
    const row = await this.owned(ownerId, id);
    await this.discoverInto(row, ownerId, "integration.discovered");
    return this.get(ownerId, id);
  }

  /** `POST /integrations/:id/refresh` */
  async refresh(ownerId: string, id: string): Promise<IntegrationDetail> {
    const row = await this.owned(ownerId, id);
    await this.discoverInto(row, ownerId, "integration.refreshed");
    return this.get(ownerId, id);
  }

  /** `PATCH /integrations/:id/tools/:toolId` — enable or disable one tool (FR-057). Disabling takes effect on the very next call. */
  async patchTool(ownerId: string, integrationId: string, toolId: string, body: IntegrationToolPatch): Promise<IntegrationTool> {
    await this.owned(ownerId, integrationId);
    const t = (await this.db.select().from(tools).where(and(eq(tools.id, toolId), eq(tools.integrationId, integrationId))).limit(1))[0];
    if (!t) throw notFound("Tool");
    await this.db.transaction(async (tx) => {
      await tx.update(tools).set({ enabled: body.enabled }).where(eq(tools.id, toolId));
      await this.audit.record({ actorKind: "user", actorId: ownerId, action: body.enabled ? "integration.tool_enabled" : "integration.tool_disabled", targetKind: "tool", targetId: toolId, outcome: "success", details: { integrationId, key: t.key } }, tx);
    });
    const detail = await this.get(ownerId, integrationId);
    const out = detail.tools.find((x) => x.id === toolId);
    if (!out) throw notFound("Tool");
    return out;
  }

  // ---- revocation ------------------------------------------------------------------------------------------

  /**
   * `DELETE /integrations/:id` — revokes every grant on its tools (audited, running executions told), removes the resource,
   * tools and assignments, aborts calls in flight, and closes the session. Returns the agents that lost access.
   */
  async remove(ownerId: string, id: string): Promise<IntegrationRevokeResult> {
    const row = await this.owned(ownerId, id);
    const toolRows: ToolRow[] = await this.db.select().from(tools).where(eq(tools.integrationId, id));
    const resourceId = await this.resourceIdOf(id);
    const toolIds = toolRows.map((t) => t.id);
    const grants = toolIds.length === 0 ? [] : await this.db.select({ id: permissionGrants.id, agentId: permissionGrants.agentId, toolId: permissionGrants.toolId, capabilities: permissionGrants.capabilities, agentName: agents.name }).from(permissionGrants).innerJoin(agents, eq(agents.id, permissionGrants.agentId)).where(and(inArray(permissionGrants.toolId, toolIds), isNull(permissionGrants.revokedAt)));
    const losing = [...new Map(grants.map((g) => [g.agentId, { id: g.agentId, name: g.agentName }])).values()];
    await this.events.run(async (ctx) => {
      for (const g of grants) {
        await ctx.tx.update(permissionGrants).set({ revokedAt: new Date(), revokedBy: "user" }).where(eq(permissionGrants.id, g.id));
        await this.audit.record({ actorKind: "user", actorId: ownerId, action: "grant.revoked", targetKind: "grant", targetId: g.id, outcome: "success", details: { reason: "integration removed", integrationId: id, toolId: g.toolId, agentId: g.agentId, capabilities: g.capabilities } }, ctx.tx);
        await this.revocation.propagate(ctx, { id: g.id, agentId: g.agentId, resourceId: null, toolId: g.toolId });
      }
      if (resourceId) {
        await ctx.tx.update(resources).set({ deletedAt: new Date(), status: "unavailable", updatedAt: new Date() }).where(eq(resources.id, resourceId));
        await this.loss.onResourcesLost(ctx, { environmentId: "", resourceIds: [resourceId], reason: "The integration was removed" });
      }
      // grants, assignments and per-tool policies go with the tools (ON DELETE CASCADE); history keeps `tool_id = NULL`
      await ctx.tx.delete(integrations).where(eq(integrations.id, id));
      await this.audit.record({ actorKind: "user", actorId: ownerId, action: "integration.revoked", targetKind: "integration", targetId: id, outcome: "success", details: { name: row.name, tools: toolRows.length, agentsLosingAccess: losing.map((a) => a.id) } }, ctx.tx);
      ctx.afterCommit(() => {
        if (resourceId) this.realtime.publish("resources", { type: "resource.removed", resourceId });
      });
    });
    await this.sessions.close(id);
    return { agentsLosingAccess: losing };
  }

  // ---- periodic liveness -----------------------------------------------------------------------------------

  async checkAll(): Promise<void> {
    const rows = await this.db.select({ id: integrations.id }).from(integrations);
    await Promise.all(rows.map((r) => this.sessions.ping(r.id).catch(() => undefined)));
  }
}

