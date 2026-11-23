import type { AgentChangeAspect } from "@nexus/contracts";

/** The parts of an execution's agent snapshot that matter for "the agent changed" (spec 003, R13). Structural: no DB types here. */
export interface SnapshotView {
  readonly modelId?: string | null;
  readonly providerKind?: string | null;
  readonly providerCredentialId?: string | null;
  readonly instructionsSha256?: string;
  readonly toolKeys?: readonly string[];
  readonly limits?: unknown;
  /** Optional: snapshots taken before spec 003 lack them and compare as "unknown". */
  readonly agentVersion?: number;
  readonly grantsDigest?: string;
  /** Spec 004: digest of the prompt settings (base mode, custom text hash, tool settings); absent in older snapshots. */
  readonly promptDigest?: string;
}

const sameSet = (a: readonly string[] | undefined, b: readonly string[] | undefined): boolean => {
  const x = [...(a ?? [])].sort();
  const y = [...(b ?? [])].sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
};

/**
 * The aspects that changed between the snapshot of the previous reply and the next one (FR-020). Instructions are compared by hash,
 * never by value; a grants change is detected through `grantsDigest` (grants do not bump the agent version, F5). When either
 * snapshot lacks `agentVersion` / `grantsDigest` the comparison is "unknown" and yields nothing: an unknown past is never a change.
 */
export function diffAgentSnapshots(prev: SnapshotView, next: SnapshotView): AgentChangeAspect[] {
  if (prev.agentVersion === undefined || prev.grantsDigest === undefined || next.agentVersion === undefined || next.grantsDigest === undefined) return [];
  const aspects: AgentChangeAspect[] = [];
  if (prev.instructionsSha256 !== next.instructionsSha256) aspects.push("instructions");
  if ((prev.modelId ?? null) !== (next.modelId ?? null)) aspects.push("model");
  if ((prev.providerKind ?? null) !== (next.providerKind ?? null) || (prev.providerCredentialId ?? null) !== (next.providerCredentialId ?? null)) aspects.push("provider");
  if (!sameSet(prev.toolKeys, next.toolKeys)) aspects.push("tools");
  if (prev.grantsDigest !== next.grantsDigest) aspects.push("grants");
  if (JSON.stringify(prev.limits ?? null) !== JSON.stringify(next.limits ?? null)) aspects.push("limits");
  // an unknown past (no digest before spec 004) is never a change
  if (prev.promptDigest !== undefined && next.promptDigest !== undefined && prev.promptDigest !== next.promptDigest) aspects.push("prompt");
  return aspects;
}
