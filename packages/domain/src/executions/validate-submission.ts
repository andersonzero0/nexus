import type { ErrorCode, ProviderStatus, ResourceType } from "@nexus/contracts";

export interface SubmissionInput {
  readonly agent: { enabled: boolean; providerCredentialId: string | null; modelId: string | null; toolKeys: readonly string[] };
  readonly credential: { id: string; status: ProviderStatus } | null;
  readonly model: { modelId: string; available: boolean } | null;
  /** Definitions of the agent's assigned tools. */
  readonly tools: ReadonlyArray<{ id?: string | undefined; key: string; kind: "global" | "resource" | "mcp"; capabilityKey: string | null; resourceType: ResourceType | null }>;
  /** Live resources the agent might use. */
  readonly resources: ReadonlyArray<{ id: string; type: ResourceType }>;
  /** Active (non-revoked) grants of this agent on resources. */
  readonly grants: ReadonlyArray<{ resourceId: string; capabilities: readonly string[] }>;
  /** Active (non-revoked) TOOL grants of this agent: what covers an integration (MCP) tool. Absent = none. */
  readonly toolGrants?: ReadonlyArray<{ toolId: string; capabilities: readonly string[] }> | undefined;
  /** Explicit narrowing chosen at submit; undefined = every resource the agent holds a grant on. */
  readonly resourceScope: readonly string[] | undefined;
}

export type SubmissionResult =
  | { ok: true }
  | { ok: false; code: Extract<ErrorCode, "AGENT_DISABLED" | "AGENT_MISCONFIGURED" | "PROVIDER_CREDENTIAL_MISSING" | "MODEL_UNAVAILABLE" | "PERMISSION_MISSING">; message: string; context?: Record<string, unknown> };

const fail = (code: Extract<SubmissionResult, { ok: false }>["code"], message: string, context?: Record<string, unknown>): SubmissionResult =>
  context ? { ok: false, code, message, context } : { ok: false, code, message };

/** FR-012: rejects a submission that could not run; mirrors `agents.status` plus per-tool grant coverage. */
export function validateSubmission(i: SubmissionInput): SubmissionResult {
  if (!i.agent.enabled) return fail("AGENT_DISABLED", "The agent is disabled");
  if (i.agent.providerCredentialId === null || i.credential === null) return fail("PROVIDER_CREDENTIAL_MISSING", "The agent has no usable provider credential");
  if (i.credential.status !== "valid") return fail("AGENT_MISCONFIGURED", `The provider credential is ${i.credential.status}`, { reason: `provider credential ${i.credential.status}` });
  if (i.agent.modelId === null) return fail("AGENT_MISCONFIGURED", "The agent has no model selected", { reason: "model not selected" });
  if (i.model === null || !i.model.available) return fail("MODEL_UNAVAILABLE", `Model ${i.agent.modelId} is not available from the provider`);

  const inScope = i.resourceScope === undefined ? i.resources : i.resources.filter((r) => i.resourceScope?.includes(r.id));
  const missing: Array<{ tool: string; capability: string }> = [];
  for (const key of i.agent.toolKeys) {
    const tool = i.tools.find((t) => t.key === key);
    if (!tool || tool.kind === "global" || tool.capabilityKey === null) continue;
    const capability = tool.capabilityKey;
    if (tool.kind === "mcp") {
      // An integration tool is covered by a grant on THAT TOOL (FR-058); the execution's resource scope does not apply to it.
      if (!(i.toolGrants ?? []).some((g) => g.toolId === tool.id && g.capabilities.includes("mcp.invoke"))) missing.push({ tool: tool.key, capability: "mcp.invoke" });
      continue;
    }
    const covered = inScope.some(
      (r) => r.type === tool.resourceType && i.grants.some((g) => g.resourceId === r.id && g.capabilities.includes(capability)),
    );
    if (!covered) missing.push({ tool: tool.key, capability });
  }
  if (missing.length > 0) return fail("PERMISSION_MISSING", "Some assigned tools have no covering permission grant", { missing });
  return { ok: true };
}
