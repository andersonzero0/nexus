import { Inject, Injectable } from "@nestjs/common";
import { CAPABILITY_CATALOG, getCapability, type ApprovalPolicy, type ApprovalPolicyCreate, type ApprovalPolicyPatch } from "@nexus/contracts";
import { uuidv7 } from "@nexus/domain";
import { and, asc, eq, isNull } from "drizzle-orm";
import { NexusError, notFound } from "../../common/errors.js";
import { isUniqueViolation } from "../../common/pg-errors.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { approvalPolicies, integrations, resources, tools } from "../../infra/db/schema/index.js";
import { AuditService } from "../audit/audit.service.js";

type PolicyRow = typeof approvalPolicies.$inferSelect;

const toDto = (p: PolicyRow): ApprovalPolicy => ({
  id: p.id,
  resourceType: p.resourceType as ApprovalPolicy["resourceType"],
  resourceId: p.resourceId,
  toolId: p.toolId,
  capabilityKey: p.capabilityKey,
  requiresApproval: p.requiresApproval,
  expiryS: p.expiryS,
  isDefault: p.isDefault,
});

/** Capabilities whose catalog default is "ask first": seeded as `is_default` type-wide policies (host write/command, fs delete, …). */
const DEFAULTS = CAPABILITY_CATALOG.filter((c) => c.defaultRequiresApproval);

/** `/approval-policies` (T187, FR-040): per resource type or per resource, with an optional expiry. */
@Injectable()
export class ApprovalPoliciesService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /** Materializes the catalog defaults for the owner. Idempotent; a default the user changed is never overwritten. */
  private async ensureDefaults(ownerId: string): Promise<void> {
    await this.db
      .insert(approvalPolicies)
      .values(DEFAULTS.map((c) => ({ id: uuidv7(), ownerId, resourceType: c.resourceType, resourceId: null, capabilityKey: c.key, requiresApproval: true, expiryS: null, isDefault: true })))
      .onConflictDoNothing();
  }

  async list(ownerId: string): Promise<ApprovalPolicy[]> {
    await this.ensureDefaults(ownerId);
    const rows = await this.db.select().from(approvalPolicies).where(eq(approvalPolicies.ownerId, ownerId)).orderBy(asc(approvalPolicies.capabilityKey), asc(approvalPolicies.createdAt));
    return rows.map(toDto);
  }

  async create(ownerId: string, body: ApprovalPolicyCreate): Promise<ApprovalPolicy> {
    await this.ensureDefaults(ownerId);
    const cap = getCapability(body.capabilityKey);
    if (!cap) throw new NexusError("VALIDATION_FAILED", `Unknown capability ${body.capabilityKey}`, { issues: [{ path: ["capabilityKey"], message: "unknown capability" }] });
    let resourceType: string | null = body.resourceType ?? null;
    if (body.toolId !== undefined) {
      // A policy for ONE integration tool: only `mcp.invoke`, and only for a tool of the owner's own integration.
      if (body.capabilityKey !== "mcp.invoke") throw new NexusError("VALIDATION_FAILED", "A policy for one tool can only be about mcp.invoke", { issues: [{ path: ["toolId"], message: "only integration tools (mcp.invoke) have per-tool policies" }] });
      const t = (await this.db.select({ id: tools.id }).from(tools).innerJoin(integrations, eq(integrations.id, tools.integrationId)).where(and(eq(tools.id, body.toolId), eq(tools.kind, "mcp"), eq(integrations.ownerId, ownerId))).limit(1))[0];
      if (!t) throw notFound("Tool");
    } else if (body.resourceId !== undefined) {
      const r = (await this.db.select({ type: resources.type }).from(resources).where(and(eq(resources.id, body.resourceId), eq(resources.ownerId, ownerId), isNull(resources.deletedAt))).limit(1))[0];
      if (!r) throw notFound("Resource");
      resourceType = r.type;
    }
    if (body.toolId === undefined && resourceType !== cap.resourceType) {
      throw new NexusError("VALIDATION_FAILED", `${body.capabilityKey} belongs to ${cap.resourceType} resources`, { issues: [{ path: [body.resourceId ? "resourceId" : "resourceType"], message: `must be a ${cap.resourceType}` }] });
    }
    try {
      const [row] = await this.db
        .insert(approvalPolicies)
        .values({ id: uuidv7(), ownerId, resourceType: body.resourceId || body.toolId ? null : resourceType, resourceId: body.resourceId ?? null, toolId: body.toolId ?? null, capabilityKey: body.capabilityKey, requiresApproval: body.requiresApproval, expiryS: body.expiryS ?? null, isDefault: false })
        .returning();
      if (!row) throw new Error("insert returned nothing");
      await this.auditChange(ownerId, "approval_policy.created", row);
      return toDto(row);
    } catch (e) {
      if (isUniqueViolation(e)) throw new NexusError("VERSION_CONFLICT", "A policy for this capability and target already exists; change it instead");
      throw e;
    }
  }

  private async owned(ownerId: string, id: string): Promise<PolicyRow> {
    const row = (await this.db.select().from(approvalPolicies).where(and(eq(approvalPolicies.id, id), eq(approvalPolicies.ownerId, ownerId))).limit(1))[0];
    if (!row) throw notFound("Approval policy");
    return row;
  }

  async patch(ownerId: string, id: string, body: ApprovalPolicyPatch): Promise<ApprovalPolicy> {
    await this.owned(ownerId, id);
    const [row] = await this.db
      .update(approvalPolicies)
      .set({ updatedAt: new Date(), ...(body.requiresApproval !== undefined ? { requiresApproval: body.requiresApproval } : {}), ...(body.expiryS !== undefined ? { expiryS: body.expiryS } : {}) })
      .where(eq(approvalPolicies.id, id))
      .returning();
    if (!row) throw notFound("Approval policy");
    await this.auditChange(ownerId, "approval_policy.updated", row);
    return toDto(row);
  }

  /** A custom policy is removed; a seeded default can only be reset to the catalog default (never deleted). */
  async remove(ownerId: string, id: string): Promise<void> {
    const row = await this.owned(ownerId, id);
    if (row.isDefault) {
      const [reset] = await this.db.update(approvalPolicies).set({ requiresApproval: getCapability(row.capabilityKey)?.defaultRequiresApproval ?? true, expiryS: null, updatedAt: new Date() }).where(eq(approvalPolicies.id, id)).returning();
      if (reset) await this.auditChange(ownerId, "approval_policy.reset", reset);
      return;
    }
    await this.db.delete(approvalPolicies).where(eq(approvalPolicies.id, id));
    await this.auditChange(ownerId, "approval_policy.deleted", row);
  }

  private async auditChange(ownerId: string, action: string, p: PolicyRow): Promise<void> {
    await this.audit.record({
      actorKind: "user",
      actorId: ownerId,
      action,
      targetKind: "approval_policy",
      targetId: p.id,
      outcome: "success",
      details: { capabilityKey: p.capabilityKey, resourceType: p.resourceType, resourceId: p.resourceId, toolId: p.toolId, requiresApproval: p.requiresApproval, expiryS: p.expiryS },
    });
  }
}
