import { getCapability, type ResourceType } from "@nexus/contracts";

export interface ApprovalPolicy {
  readonly id: string;
  /** Exactly one of `resourceType` / `resourceId` / `toolId` is set. */
  readonly resourceType: ResourceType | null;
  readonly resourceId: string | null;
  /** A policy for one integration tool (`mcp.invoke`). */
  readonly toolId?: string | null | undefined;
  readonly capabilityKey: string;
  readonly requiresApproval: boolean;
  /** Seconds a pending request lives; `null` = never expires (expiry is always a rejection). */
  readonly expiryS?: number | null | undefined;
}

export interface ApprovalRequirement {
  readonly requiresApproval: boolean;
  readonly policyId: string | null;
  /** Expiry of the winning policy, or `null` when none applies (then the user-level default decides). */
  readonly expiryS: number | null;
}

/** Resolution: tool-specific → resource-specific → type-wide policy → capability-catalog default (data-model `approval_policies`). */
export function resolveApprovalRequirement(
  capabilityKey: string,
  resourceId: string | null,
  resourceType: ResourceType | null,
  policies: readonly ApprovalPolicy[],
  toolId: string | null = null,
): ApprovalRequirement {
  const forTool = policies.find((p) => p.capabilityKey === capabilityKey && toolId !== null && p.toolId === toolId);
  if (forTool) return { requiresApproval: forTool.requiresApproval, policyId: forTool.id, expiryS: forTool.expiryS ?? null };
  const specific = policies.find((p) => p.capabilityKey === capabilityKey && resourceId !== null && p.resourceId === resourceId);
  if (specific) return { requiresApproval: specific.requiresApproval, policyId: specific.id, expiryS: specific.expiryS ?? null };
  const typed = policies.find((p) => p.capabilityKey === capabilityKey && p.resourceId === null && (p.toolId ?? null) === null && resourceType !== null && p.resourceType === resourceType);
  if (typed) return { requiresApproval: typed.requiresApproval, policyId: typed.id, expiryS: typed.expiryS ?? null };
  return { requiresApproval: getCapability(capabilityKey)?.defaultRequiresApproval ?? true, policyId: null, expiryS: null };
}

/** `expiry_s` of the policy wins; otherwise the user's `approval_expiry_s` setting; otherwise never. */
export function effectiveExpiryS(policyExpiryS: number | null, userDefaultExpiryS: number | null): number | null {
  return policyExpiryS ?? userDefaultExpiryS;
}
