import { AgentAccessSchema, AgentSchema, AgentSummarySchema, ExecutionSubmittedSchema, ToolSummarySchema, type AgentCreate, type AgentDisable, type AgentPatch } from "@nexus/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { useApi } from "../../app/providers";
import { invalidateAndSync } from "../../shared/sync/broadcast";

export const AGENTS_KEY = ["agents"] as const;

export function useAgents() {
  const api = useApi();
  // the list is edited from many places (conversations, the API, other tabs): look again whenever a screen opens
  return useQuery({ queryKey: AGENTS_KEY, refetchOnMount: "always", queryFn: () => api.get("/agents", { schema: z.array(AgentSummarySchema) }) });
}

export function useAgent(id: string | null) {
  const api = useApi();
  return useQuery({ queryKey: [...AGENTS_KEY, id], enabled: !!id, queryFn: () => api.get(`/agents/${id ?? ""}`, { schema: AgentSchema }) });
}

/** What one agent can reach: tools, authorized resources, granted capabilities and warnings (FR-006). */
export function useAgentAccess(id: string | null) {
  const api = useApi();
  return useQuery({ queryKey: [...AGENTS_KEY, id, "access"], enabled: !!id, queryFn: () => api.get(`/agents/${id ?? ""}/access`, { schema: AgentAccessSchema }) });
}

export function useTools() {
  const api = useApi();
  return useQuery({ queryKey: ["tools"], staleTime: 60_000, queryFn: () => api.get("/tools", { schema: z.array(ToolSummarySchema) }) });
}

export function useSaveAgent() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, create, patch }: { id?: string | undefined; create?: AgentCreate; patch?: AgentPatch }) =>
      id ? api.patch(`/agents/${id}`, patch, { schema: AgentSchema }) : api.post("/agents", create, { schema: AgentSchema }),
    onSuccess: () => invalidateAndSync(qc, AGENTS_KEY),
  });
}

export function useEnableAgent() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post(`/agents/${id}/enable`, undefined, { schema: AgentSchema }),
    onSuccess: () => invalidateAndSync(qc, AGENTS_KEY),
  });
}

export function useDisableAgent() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: AgentDisable }) => api.post(`/agents/${id}/disable`, body, { schema: AgentSchema }),
    onSuccess: () => invalidateAndSync(qc, AGENTS_KEY, ["executions"]),
  });
}

export function useDeleteAgent() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, deleteHistory }: { id: string; deleteHistory: boolean }) => api.delete(`/agents/${id}`, { query: { deleteHistory } }),
    onSuccess: () => invalidateAndSync(qc, AGENTS_KEY),
  });
}

export function useSubmitExecution() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ agentId, task }: { agentId: string; task: string }) => api.post(`/agents/${agentId}/executions`, { task }, { schema: ExecutionSubmittedSchema }),
    onSuccess: () => invalidateAndSync(qc, ["executions"]),
  });
}
