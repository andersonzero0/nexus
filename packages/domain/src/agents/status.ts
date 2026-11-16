import type { AgentStatus, ProviderStatus } from "@nexus/contracts";

export interface AgentStatusInput {
  readonly enabled: boolean;
  readonly providerCredentialId: string | null;
  readonly modelId: string | null;
  /** The referenced credential, or null if absent/deleted. */
  readonly credential: { readonly status: ProviderStatus } | null;
  /** The catalog entry for (credential, modelId), or null. */
  readonly model: { readonly available: boolean } | null;
}

export interface AgentStatusResult {
  readonly status: AgentStatus;
  readonly reasons: string[];
}

/** `disabled` if `!enabled`; else `misconfigured` if credential missing/invalid or model unavailable; else `enabled`. */
export function deriveAgentStatus(i: AgentStatusInput): AgentStatusResult {
  if (!i.enabled) return { status: "disabled", reasons: [] };
  const reasons: string[] = [];
  if (i.providerCredentialId === null || i.credential === null) reasons.push("provider credential missing");
  else if (i.credential.status === "invalid") reasons.push("provider credential invalid");
  else if (i.credential.status === "unverified") reasons.push("provider credential not verified");
  if (i.modelId === null) reasons.push("model not selected");
  else if (i.model === null || !i.model.available) reasons.push("model unavailable");
  return reasons.length > 0 ? { status: "misconfigured", reasons } : { status: "enabled", reasons: [] };
}
