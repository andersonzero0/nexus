import { Inject, Injectable } from "@nestjs/common";
import { and, eq, isNull } from "drizzle-orm";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { permissionGrants, resourceLeases, resources } from "../../infra/db/schema/index.js";
import type { AuthDecision, AuthorizeInput, Authorizer } from "./authorizer.js";

/**
 * Authorizer for US2: global tools as before; resource tools need an ACTIVE grant (read fresh on every call, never
 * cached) whose capabilities include the tool's capability, on a resource that is in the execution's scope.
 * A resource that is not `available`, or that the user has taken control of, HOLDS the call instead of denying it.
 * US3 (T171) replaces this with `domain/permissions.authorize` (policies, approvals); the default stays deny.
 */
@Injectable()
export class GrantsAuthorizer implements Authorizer {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async authorize(i: AuthorizeInput): Promise<AuthDecision> {
    const { tool } = i;
    if (!tool.enabled || !i.assigned) return { kind: "deny", code: "NOT_AUTHORIZED", reason: `no authorization for ${tool.key}` };
    if (tool.kind === "global") return { kind: "allow" };
    if (tool.kind !== "resource" || !i.resourceId || !tool.capabilityKey) return { kind: "deny", code: "NOT_AUTHORIZED", reason: `no authorization for ${tool.key}` };

    const resource = (await this.db.select().from(resources).where(and(eq(resources.id, i.resourceId), eq(resources.ownerId, i.execution.ownerId), isNull(resources.deletedAt))).limit(1))[0];
    if (!resource || !i.execution.resourceScope.includes(resource.id)) return { kind: "deny", code: "RESOURCE_NOT_IN_SCOPE", reason: "the resource is not in this execution's scope" };

    const grant = (await this.db.select().from(permissionGrants).where(and(eq(permissionGrants.agentId, i.execution.agentId), eq(permissionGrants.resourceId, resource.id), isNull(permissionGrants.revokedAt))).limit(1))[0];
    if (!grant) return { kind: "deny", code: "NOT_AUTHORIZED", reason: `the agent has no access to ${resource.name}` };
    if (!grant.capabilities.includes(tool.capabilityKey)) return { kind: "deny", code: "NOT_AUTHORIZED", reason: `the grant for ${resource.name} does not include ${tool.capabilityKey}` };

    const control = (await this.db.select({ id: resourceLeases.id }).from(resourceLeases).where(and(eq(resourceLeases.resourceId, resource.id), eq(resourceLeases.holderKind, "user_control"), isNull(resourceLeases.releasedAt))).limit(1))[0];
    if (control) return { kind: "hold", reason: "user_control" };
    if (resource.status !== "available") return { kind: "hold", reason: "resource_unavailable" };
    return { kind: "allow", grantId: grant.id };
  }
}
