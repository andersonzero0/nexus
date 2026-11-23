import { Inject, Injectable } from "@nestjs/common";
import { HostTerminalConfigSchema, type ResourceType } from "@nexus/contracts";
import { authorize, type ApprovalPolicy, type AuthorizeGrant, type AuthorizeResource } from "@nexus/domain";
import { Ajv, type ValidateFunction } from "ajv";
import addFormats from "ajv-formats";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { DATABASE, type Database, type DbOrTx } from "../../infra/db/client.js";
import { approvalPolicies, permissionGrants, resourceLeases, resources, tools } from "../../infra/db/schema/index.js";
import type { ToolManifestEntry } from "@nexus/contracts";

export type DryRunVerdict = "will_run" | "would_ask_approval" | "would_be_denied";
export interface DryRunLabel {
  readonly verdict: DryRunVerdict;
  readonly reason?: string;
}

export interface DryRunContext {
  readonly ownerId: string;
  readonly agentId: string;
  /** The tools this configuration offers (a call outside them is denied, like `TOOL_NOT_OFFERED`). */
  readonly offered: readonly ToolManifestEntry[];
}

/**
 * Labels what a proposed tool call WOULD do, for a prompt Test (FR-021, SC-016). It is read-only: tool lookup, input validation, resource
 * resolution and the pure `authorize()` against CURRENT grants and policies. It inserts nothing, calls no adapter and never imports the
 * Tool Gateway (layer rule): a Test cannot run, request an approval for, or record anything.
 */
@Injectable()
export class DryRunAuthorizer {
  private readonly ajv = new Ajv({ allErrors: true, strict: false });
  private readonly validators = new Map<string, ValidateFunction>();

  constructor(@Inject(DATABASE) private readonly db: Database) {
    addFormats.default(this.ajv);
  }

  private validatorFor(key: string, schema: unknown): ValidateFunction {
    let v = this.validators.get(key);
    if (!v) {
      v = this.ajv.compile(schema as object);
      this.validators.set(key, v);
    }
    return v;
  }

  async label(ctx: DryRunContext, call: { name: string; input: unknown }, db: DbOrTx = this.db): Promise<DryRunLabel> {
    const deny = (reason: string): DryRunLabel => ({ verdict: "would_be_denied", reason });
    const tool = (await db.select().from(tools).where(eq(tools.key, call.name)).limit(1))[0];
    if (!tool) return deny(`There is no tool "${call.name}".`);
    if (!ctx.offered.some((t) => t.key === tool.key)) return deny(`Tool "${tool.key}" would not be available to the agent in this setup.`);
    if (!tool.enabled) return deny(`Tool "${tool.key}" is disabled.`);
    const input = (call.input !== null && typeof call.input === "object" ? call.input : {}) as Record<string, unknown>;
    const validate = this.validatorFor(tool.key, tool.inputSchema);
    if (!validate(input)) return deny(`The input does not match the tool: ${(validate.errors ?? []).map((e) => `${e.instancePath || "input"} ${e.message ?? "is invalid"}`).join("; ")}`);

    let resource: AuthorizeResource | null = null;
    if (tool.kind !== "global") {
      const found = await this.resolveResource(db, ctx, tool.resourceType, tool.kind === "mcp", input);
      if ("failure" in found) return deny(found.failure);
      resource = found.resource;
    }
    const grant = tool.kind === "global" ? null : await this.loadGrant(db, ctx.agentId, tool.kind === "mcp" ? { toolId: tool.id } : { resourceId: resource?.id ?? null });
    const userControl = resource ? await this.userControls(db, resource.id) : false;
    const decision = authorize({
      tool: { id: tool.id, key: tool.key, kind: tool.kind as "global" | "resource" | "mcp", enabled: tool.enabled, capabilityKey: tool.capabilityKey, resourceType: tool.resourceType as ResourceType | null },
      assigned: true,
      resource,
      resourceInScope: resource !== null,
      grant,
      userControl,
      policies: await this.policies(db, ctx.ownerId),
      input,
    });
    switch (decision.kind) {
      case "allow": return { verdict: "will_run" };
      case "require_approval": return { verdict: "would_ask_approval", reason: "An approval policy asks the owner first." };
      case "hold": return deny(decision.reason === "user_control" ? "You are controlling the resource at that moment." : "The resource is not available right now.");
      case "deny": return deny(decision.reason);
    }
  }

  /** Resource resolution against what the agent is granted now: by id, by name (`resource`), or the only one of the type. */
  private async resolveResource(db: DbOrTx, ctx: DryRunContext, type: string | null, mcp: boolean, input: Record<string, unknown>): Promise<{ resource: AuthorizeResource } | { failure: string }> {
    if (mcp) {
      return { resource: { id: "mcp", type: "mcp_server", status: "available", capabilities: [] } };
    }
    const rows = await db
      .select({ r: resources })
      .from(permissionGrants)
      .innerJoin(resources, eq(resources.id, permissionGrants.resourceId))
      .where(and(eq(permissionGrants.agentId, ctx.agentId), isNull(permissionGrants.revokedAt), isNull(resources.deletedAt), type ? eq(resources.type, type) : undefined));
    const candidates = [...new Map(rows.map((x) => [x.r.id, x.r])).values()];
    const byId = typeof input["resourceId"] === "string" ? candidates.find((c) => c.id === input["resourceId"]) : undefined;
    const byName = typeof input["resource"] === "string" ? candidates.filter((c) => c.name.toLowerCase() === (input["resource"] as string).trim().toLowerCase()) : [];
    const picked = typeof input["resourceId"] === "string" ? byId : typeof input["resource"] === "string" ? (byName.length === 1 ? byName[0] : undefined) : candidates.length === 1 ? candidates[0] : undefined;
    if (!picked) {
      const names = candidates.map((c) => `"${c.name}"`).sort().slice(0, 10).join(", ");
      return { failure: candidates.length === 0 ? "The agent has no resource of that kind." : typeof input["resource"] === "string" || typeof input["resourceId"] === "string" ? `No such resource. It can use: ${names}.` : `Several resources fit; the call must name one of: ${names}.` };
    }
    const base: AuthorizeResource = { id: picked.id, type: picked.type as ResourceType, status: picked.status as AuthorizeResource["status"], capabilities: picked.capabilities };
    if (picked.type !== "host_terminal") return { resource: base };
    const cfg = HostTerminalConfigSchema.safeParse(picked.config);
    return { resource: { ...base, scope: cfg.success ? { commands: cfg.data.allowedCommands, cwds: cfg.data.allowedCwds } : { commands: [], cwds: [] } } };
  }

  private async loadGrant(db: DbOrTx, agentId: string, target: { resourceId: string | null } | { toolId: string }): Promise<AuthorizeGrant | null> {
    const targetCond = "toolId" in target ? eq(permissionGrants.toolId, target.toolId) : target.resourceId ? eq(permissionGrants.resourceId, target.resourceId) : undefined;
    if (!targetCond) return null;
    const g = (await db.select().from(permissionGrants).where(and(eq(permissionGrants.agentId, agentId), targetCond)).orderBy(sql`${permissionGrants.revokedAt} IS NULL DESC`, desc(permissionGrants.grantedAt)).limit(1))[0];
    return g ? { id: g.id, capabilities: g.capabilities, restrictions: g.restrictions, revoked: g.revokedAt !== null } : null;
  }

  private async userControls(db: DbOrTx, resourceId: string): Promise<boolean> {
    return (await db.select({ id: resourceLeases.id }).from(resourceLeases).where(and(eq(resourceLeases.resourceId, resourceId), eq(resourceLeases.holderKind, "user_control"), isNull(resourceLeases.releasedAt))).limit(1))[0] !== undefined;
  }

  private async policies(db: DbOrTx, ownerId: string): Promise<readonly ApprovalPolicy[]> {
    const rows = await db.select().from(approvalPolicies).where(eq(approvalPolicies.ownerId, ownerId));
    return rows.map((p) => ({ id: p.id, resourceType: p.resourceType as ResourceType | null, resourceId: p.resourceId, toolId: p.toolId, capabilityKey: p.capabilityKey, requiresApproval: p.requiresApproval, expiryS: p.expiryS }));
  }
}
