import { Inject, Injectable } from "@nestjs/common";
import { HostFolderConfigSchema, HostTerminalConfigSchema, type ResourceType } from "@nexus/contracts";
import { PROJECT_CONFIG_PROGRAMS, authorize, writableOverlap, type ApprovalPolicy, type AuthorizeGrant, type AuthorizeResource } from "@nexus/domain";
import { realpath } from "node:fs/promises";
import { basename } from "node:path";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { DATABASE, type Database, type DbOrTx } from "../../infra/db/client.js";
import { approvalPolicies, permissionGrants, resourceLeases, resources } from "../../infra/db/schema/index.js";
import type { AuthDecision, AuthorizeInput, Authorizer } from "./authorizer.js";

/**
 * Gateway step 7 (T171): feeds `domain/permissions.authorize` with CURRENT state read fresh for every call — the
 * grant, the resource, the user-control lease. Nothing is cached across calls, so a revocation, a status change or a
 * take-control is effective for the very next operation (FR-035, FR-036, SC-007). The decision itself is pure and lives
 * in the domain package; this class only loads facts and maps the verdict onto the gateway's port.
 */
@Injectable()
export class DomainAuthorizer implements Authorizer {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async authorize(i: AuthorizeInput): Promise<AuthDecision> {
    const { tool, execution } = i;
    const db = i.db ?? this.db;
    const resource = i.resourceId ? await this.loadResource(db, i.resourceId, execution.ownerId) : null;
    const grant = tool.kind === "global" ? null : await this.loadGrant(db, execution.agentId, tool.kind === "mcp" ? { toolId: tool.id } : { resourceId: resource?.id ?? null });
    const userControl = resource ? await this.userControls(db, resource.id) : false;

    const decision = authorize({
      tool: { id: tool.id, key: tool.key, kind: tool.kind as "global" | "resource" | "mcp", enabled: tool.enabled, capabilityKey: tool.capabilityKey, resourceType: tool.resourceType as ResourceType | null },
      assigned: i.assigned,
      resource,
      resourceInScope: resource !== null && execution.resourceScope.includes(resource.id),
      grant,
      userControl,
      policies: await this.policies(db, execution.ownerId),
      input: (i.input ?? {}) as Record<string, unknown>,
    });

    // Not decidable from the grant/resource alone: a program that runs project-defined code must not run where this same
    // agent can write (it could plant that code first). Checked on every call, with current grants.
    if ((decision.kind === "allow" || decision.kind === "require_approval") && tool.key === "host_terminal.exec") {
      const planted = await this.writableProjectDir(db, execution.agentId, execution.ownerId, (i.input ?? {}) as Record<string, unknown>);
      if (planted) return { kind: "deny", code: "HOST_COMMAND_NOT_ALLOWED", reason: planted };
    }

    switch (decision.kind) {
      case "allow":
        return decision.grantId ? { kind: "allow", grantId: decision.grantId } : { kind: "allow" };
      case "deny":
        return { kind: "deny", code: decision.code, reason: decision.reason };
      case "hold":
        return { kind: "hold", reason: decision.reason };
      case "require_approval":
        return {
          kind: "require_approval",
          capabilityKey: decision.capabilityKey,
          expiryS: decision.expiryS,
          ...(decision.policyId ? { policyId: decision.policyId } : {}),
          ...(decision.grantId ? { grantId: decision.grantId } : {}),
        };
    }
  }

  /** A denial reason when the command reads project config and the agent can write the directory it would run in. */
  private async writableProjectDir(db: DbOrTx, agentId: string, ownerId: string, input: Record<string, unknown>): Promise<string | undefined> {
    const command = typeof input["command"] === "string" ? input["command"] : "";
    const cwd = typeof input["cwd"] === "string" ? input["cwd"] : "";
    if (!PROJECT_CONFIG_PROGRAMS.has(basename(command)) || cwd === "") return undefined;
    const rows = await db
      .select({ config: resources.config, capabilities: resources.capabilities, grantCaps: permissionGrants.capabilities })
      .from(permissionGrants)
      .innerJoin(resources, eq(resources.id, permissionGrants.resourceId))
      .where(and(eq(permissionGrants.agentId, agentId), isNull(permissionGrants.revokedAt), eq(resources.type, "host_filesystem"), eq(resources.ownerId, ownerId), isNull(resources.deletedAt)));
    const writable: string[] = [];
    for (const r of rows) {
      const writes = (c: readonly string[]): boolean => c.includes("host_fs.write") || c.includes("host_fs.delete");
      const cfg = HostFolderConfigSchema.safeParse(r.config);
      if (cfg.success && writes(r.grantCaps) && writes(r.capabilities)) writable.push(cfg.data.root);
    }
    if (writable.length === 0) return undefined;
    // the lexical path and where it really leads (a link inside a read-only folder can point into a writable one)
    const real = await realpath(cwd).catch(() => cwd);
    const hit = writableOverlap(cwd, writable) ?? writableOverlap(real, writable);
    return hit === undefined
      ? undefined
      : `${basename(command)} reads configuration from the directory it runs in, and this agent can write to ${hit}, so it could plant code for it to run. Give the agent read-only access to that folder, or remove its write grant.`;
  }

  private async loadResource(db: DbOrTx, id: string, ownerId: string): Promise<AuthorizeResource | null> {
    const r = (await db.select().from(resources).where(and(eq(resources.id, id), eq(resources.ownerId, ownerId), isNull(resources.deletedAt))).limit(1))[0];
    if (!r) return null;
    const base = { id: r.id, type: r.type as ResourceType, status: r.status as AuthorizeResource["status"], capabilities: r.capabilities };
    if (r.type !== "host_terminal") return base;
    // A host terminal whose stored scope no longer validates allows nothing (fail closed).
    const cfg = HostTerminalConfigSchema.safeParse(r.config);
    return { ...base, scope: cfg.success ? { commands: cfg.data.allowedCommands, cwds: cfg.data.allowedCwds } : { commands: [], cwds: [] } };
  }

  /** The active grant, or — only to explain a denial — the most recent revoked one. */
  private async loadGrant(db: DbOrTx, agentId: string, target: { resourceId: string | null } | { toolId: string }): Promise<AuthorizeGrant | null> {
    const targetCond = "toolId" in target ? eq(permissionGrants.toolId, target.toolId) : target.resourceId ? eq(permissionGrants.resourceId, target.resourceId) : undefined;
    if (!targetCond) return null;
    const g = (
      await db
        .select()
        .from(permissionGrants)
        .where(and(eq(permissionGrants.agentId, agentId), targetCond))
        .orderBy(sql`${permissionGrants.revokedAt} IS NULL DESC`, desc(permissionGrants.grantedAt))
        .limit(1)
    )[0];
    return g ? { id: g.id, capabilities: g.capabilities, restrictions: g.restrictions, revoked: g.revokedAt !== null } : null;
  }

  private async userControls(db: DbOrTx, resourceId: string): Promise<boolean> {
    const l = (await db.select({ id: resourceLeases.id }).from(resourceLeases).where(and(eq(resourceLeases.resourceId, resourceId), eq(resourceLeases.holderKind, "user_control"), isNull(resourceLeases.releasedAt))).limit(1))[0];
    return l !== undefined;
  }

  /** The owner's CURRENT approval policies (read through the gateway transaction like everything else here). */
  private async policies(db: DbOrTx, ownerId: string): Promise<readonly ApprovalPolicy[]> {
    const rows = await db.select().from(approvalPolicies).where(eq(approvalPolicies.ownerId, ownerId));
    return rows.map((p) => ({ id: p.id, resourceType: p.resourceType as ResourceType | null, resourceId: p.resourceId, toolId: p.toolId, capabilityKey: p.capabilityKey, requiresApproval: p.requiresApproval, expiryS: p.expiryS }));
  }
}
