import { getCapability, type ApprovalPolicy } from "@nexus/contracts";

export interface EffectiveApproval {
  readonly requiresApproval: boolean;
  readonly expiryS: number | null;
  /** The resource-specific policy that decides it (what "Reset" deletes); `null` ⇒ inherited from the type or the built-in default. */
  readonly override: ApprovalPolicy | null;
}

/**
 * What applies to one capability of one resource: a resource-specific policy wins over a type-wide one, which wins over the built-in
 * default (same rule as the approvals page, FR-040).
 */
export function effectiveApproval(policies: readonly ApprovalPolicy[], resource: { id: string; type: string }, capabilityKey: string): EffectiveApproval {
  const forCap = policies.filter((p) => p.capabilityKey === capabilityKey);
  const override = forCap.find((p) => p.resourceId === resource.id) ?? null;
  if (override) return { requiresApproval: override.requiresApproval, expiryS: override.expiryS, override };
  const typeWide = forCap.find((p) => p.resourceId === null && p.resourceType === resource.type);
  if (typeWide) return { requiresApproval: typeWide.requiresApproval, expiryS: typeWide.expiryS, override: null };
  return { requiresApproval: getCapability(capabilityKey)?.defaultRequiresApproval ?? false, expiryS: null, override: null };
}
