import { LabelViewSchema, QualityViewSchema, type LabelCreate, type OwnerLabel } from "@nexus/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { useApi } from "../../app/providers";

const labelsKey = (executionId: string) => ["executions", executionId, "labels"] as const;
const qualityKey = (agentId: string) => ["agents", agentId, "quality"] as const;

export function useExecutionLabels(executionId: string) {
  const api = useApi();
  return useQuery({ queryKey: labelsKey(executionId), queryFn: () => api.get(`/executions/${executionId}/labels`, { schema: z.array(LabelViewSchema) }) });
}

function useRefresh(executionId: string): () => Promise<void> {
  const qc = useQueryClient();
  return async () => {
    await qc.invalidateQueries({ queryKey: labelsKey(executionId) });
    await qc.invalidateQueries({ predicate: (q) => q.queryKey[0] === "agents" && q.queryKey[2] === "quality" });
  };
}

export function useAddLabel(executionId: string) {
  const api = useApi();
  const refresh = useRefresh(executionId);
  return useMutation({ mutationFn: (body: LabelCreate) => api.post(`/executions/${executionId}/labels`, body, { schema: LabelViewSchema }), onSuccess: refresh });
}

export function useRemoveLabel(executionId: string) {
  const api = useApi();
  const refresh = useRefresh(executionId);
  return useMutation({ mutationFn: (label: OwnerLabel) => api.delete(`/executions/${executionId}/labels/${label}`), onSuccess: refresh });
}

export function useAgentQuality(agentId: string, period: { from: string; to: string }) {
  const api = useApi();
  return useQuery({ queryKey: [...qualityKey(agentId), period.from, period.to], queryFn: () => api.get(`/agents/${agentId}/quality`, { query: period, schema: QualityViewSchema }) });
}
