import { AgentSchema, ApprovalPolicySchema, GrantSchema, IntegrationDetailSchema, IntegrationRevokeResultSchema, IntegrationSchema, IntegrationToolSchema, type IntegrationCreate, type IntegrationPatch } from "@nexus/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { useApi } from "../../app/providers";
import { invalidateAndSync } from "../../shared/sync/broadcast";
import { AGENTS_KEY } from "../agents/api";
import { approvalKeys } from "../approvals/api";
import { grantKeys } from "../permissions/api";
import { resourceKeys } from "../resources/api";

export const integrationKeys = { all: ["integrations"] as const, detail: (id: string) => ["integrations", "detail", id] as const };
const POLL_MS = 10_000;

export function useIntegrations() {
  const api = useApi();
  return useQuery({ queryKey: integrationKeys.all, queryFn: () => api.get("/integrations", { schema: z.array(IntegrationSchema) }), refetchInterval: POLL_MS });
}

export function useIntegration(id: string | null) {
  const api = useApi();
  return useQuery({ queryKey: integrationKeys.detail(id ?? ""), enabled: id !== null, queryFn: () => api.get(`/integrations/${id ?? ""}`, { schema: IntegrationDetailSchema }), refetchInterval: POLL_MS });
}

function useRefresh(): () => Promise<void> {
  const qc = useQueryClient();
  return async () => {
    await invalidateAndSync(qc, integrationKeys.all);
    await invalidateAndSync(qc, resourceKeys.list);
  };
}

export function useRegisterIntegration() {
  const api = useApi();
  const refresh = useRefresh();
  return useMutation({ mutationFn: (body: IntegrationCreate) => api.post("/integrations", body, { schema: IntegrationDetailSchema }), onSettled: refresh });
}

/** The "use the server's description" switch and the owner's note (spec 004, FR-024/026). */
export function usePatchIntegration(id: string) {
  const api = useApi();
  const refresh = useRefresh();
  return useMutation({ mutationFn: (body: IntegrationPatch) => api.patch(`/integrations/${id}`, body, { schema: IntegrationDetailSchema }), onSettled: refresh });
}

export function useRefreshIntegration() {
  const api = useApi();
  const refresh = useRefresh();
  return useMutation({ mutationFn: (id: string) => api.post(`/integrations/${id}/refresh`, undefined, { schema: IntegrationDetailSchema }), onSettled: refresh });
}

export function useRemoveIntegration() {
  const api = useApi();
  const refresh = useRefresh();
  return useMutation({ mutationFn: (id: string) => api.delete(`/integrations/${id}`, { schema: IntegrationRevokeResultSchema }), onSettled: refresh });
}

export function useToggleTool(integrationId: string) {
  const api = useApi();
  const refresh = useRefresh();
  return useMutation({ mutationFn: ({ toolId, enabled }: { toolId: string; enabled: boolean }) => api.patch(`/integrations/${integrationId}/tools/${toolId}`, { enabled }, { schema: IntegrationToolSchema }), onSettled: refresh });
}

/** Gives ONE agent ONE tool: a tool grant, plus the tool in the agent's tool list (a tool only runs when it is both assigned and granted). */
export function useGrantToolToAgent() {
  const api = useApi();
  const qc = useQueryClient();
  const refresh = useRefresh();
  return useMutation({
    mutationFn: async ({ agentId, toolId, toolKey }: { agentId: string; toolId: string; toolKey: string }) => {
      await api.post("/grants", { agentId, targetKind: "tool", toolId, capabilities: ["mcp.invoke"] }, { schema: GrantSchema });
      const agent = await api.get(`/agents/${agentId}`, { schema: AgentSchema });
      if (!agent.toolKeys.includes(toolKey)) await api.patch(`/agents/${agentId}`, { toolKeys: [...agent.toolKeys, toolKey], ifVersion: agent.version });
    },
    onSettled: async () => {
      await refresh();
      await invalidateAndSync(qc, AGENTS_KEY, grantKeys.active);
    },
  });
}

export function useRevokeToolGrant() {
  const api = useApi();
  const qc = useQueryClient();
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (grantId: string) => api.delete(`/grants/${grantId}`),
    onSettled: async () => {
      await refresh();
      await invalidateAndSync(qc, AGENTS_KEY, grantKeys.active);
    },
  });
}

/** "Ask me first" for one tool: a policy of its own on `mcp.invoke`. */
export function useSetToolApproval() {
  const api = useApi();
  const qc = useQueryClient();
  const refresh = useRefresh();
  return useMutation({
    mutationFn: async ({ toolId, ask }: { toolId: string; ask: boolean }) => {
      const policies = await api.get("/approval-policies", { schema: z.array(ApprovalPolicySchema) });
      const existing = policies.find((p) => p.toolId === toolId);
      if (ask) {
        if (existing) await api.patch(`/approval-policies/${existing.id}`, { requiresApproval: true });
        else await api.post("/approval-policies", { capabilityKey: "mcp.invoke", toolId, requiresApproval: true });
      } else if (existing) {
        await api.delete(`/approval-policies/${existing.id}`);
      }
    },
    onSettled: async () => {
      await refresh();
      await invalidateAndSync(qc, approvalKeys.policies);
    },
  });
}
