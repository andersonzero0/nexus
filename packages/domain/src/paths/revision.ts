import { createHash } from "node:crypto";

/**
 * Fingerprint of the host-capability set. The control plane computes it for what the user enabled and the bridge for what
 * it holds; equal fingerprints = in sync. Order-independent. Both sides hash the schema-parsed objects, so key order matches.
 */
export function hostCapabilityRevision(capabilities: ReadonlyArray<{ readonly resourceId: string }>): string {
  const canonical = [...capabilities].sort((a, b) => a.resourceId.localeCompare(b.resourceId));
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex").slice(0, 16);
}
