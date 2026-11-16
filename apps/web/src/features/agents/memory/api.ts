import { MemoryItemSchema } from "@nexus/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { useApi } from "../../../app/providers";

const key = (agentId: string) => ["agents", agentId, "memory"] as const;

export function useAgentMemory(agentId: string) {
  const api = useApi();
  return useQuery({ queryKey: key(agentId), queryFn: () => api.get(`/agents/${agentId}/memory`, { schema: z.array(MemoryItemSchema) }) });
}

export function useDeleteMemoryItem(agentId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({ mutationFn: (itemId: string) => api.delete(`/agents/${agentId}/memory/${itemId}`), onSuccess: () => qc.invalidateQueries({ queryKey: key(agentId) }) });
}

export function useClearMemory(agentId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({ mutationFn: () => api.delete(`/agents/${agentId}/memory`), onSuccess: () => qc.invalidateQueries({ queryKey: key(agentId) }) });
}
