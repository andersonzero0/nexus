import { MemoryItemSchema, MemorySummarySchema, type MemoryApprove, type MemoryCreate, type MemoryListQuery, type MemoryPatch, type MemoryTeach } from "@nexus/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { useApi } from "../../../app/providers";

/** Every memory query of an agent shares this prefix, so one invalidation refreshes the list, the review list and the summary. */
const base = (agentId: string) => ["agents", agentId, "memory"] as const;
const listKey = (agentId: string, q: MemoryListQuery) => [...base(agentId), "list", q.status ?? "", q.type ?? "", q.stale ?? ""] as const;
const summaryKey = (agentId: string) => [...base(agentId), "summary"] as const;

export function useAgentMemory(agentId: string, q: MemoryListQuery = {}) {
  const api = useApi();
  return useQuery({
    queryKey: listKey(agentId, q),
    queryFn: () => api.get(`/agents/${agentId}/memory`, { query: { ...(q.status ? { status: q.status } : {}), ...(q.type ? { type: q.type } : {}), ...(q.stale ? { stale: q.stale } : {}) }, schema: z.array(MemoryItemSchema) }),
  });
}

export function useMemorySummary(agentId: string) {
  const api = useApi();
  return useQuery({ queryKey: summaryKey(agentId), queryFn: () => api.get(`/agents/${agentId}/memory/summary`, { schema: MemorySummarySchema }) });
}

function useRefresh(agentId: string): () => Promise<void> {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: base(agentId) });
}

export function useCreateMemory(agentId: string) {
  const api = useApi();
  const refresh = useRefresh(agentId);
  return useMutation({ mutationFn: (body: MemoryCreate) => api.post(`/agents/${agentId}/memory`, body, { schema: MemoryItemSchema }), onSuccess: refresh });
}

export function usePatchMemory(agentId: string) {
  const api = useApi();
  const refresh = useRefresh(agentId);
  return useMutation({ mutationFn: ({ id, body }: { id: string; body: MemoryPatch }) => api.patch(`/agents/${agentId}/memory/${id}`, body, { schema: MemoryItemSchema }), onSuccess: refresh });
}

export function useApproveMemory(agentId: string) {
  const api = useApi();
  const refresh = useRefresh(agentId);
  return useMutation({ mutationFn: ({ id, body }: { id: string; body?: MemoryApprove }) => api.post(`/agents/${agentId}/memory/${id}/approve`, body ?? {}, { schema: MemoryItemSchema }), onSuccess: refresh });
}

export function useRejectMemory(agentId: string) {
  const api = useApi();
  const refresh = useRefresh(agentId);
  return useMutation({ mutationFn: (id: string) => api.post(`/agents/${agentId}/memory/${id}/reject`, {}), onSuccess: refresh });
}

export function useDeleteMemoryItem(agentId: string) {
  const api = useApi();
  const refresh = useRefresh(agentId);
  return useMutation({ mutationFn: (itemId: string) => api.delete(`/agents/${agentId}/memory/${itemId}`), onSuccess: refresh });
}

export function useBulkDeleteMemory(agentId: string) {
  const api = useApi();
  const refresh = useRefresh(agentId);
  return useMutation({ mutationFn: (ids: readonly string[]) => api.post(`/agents/${agentId}/memory/bulk-delete`, { ids: [...ids] }, { schema: z.object({ removed: z.number() }) }), onSuccess: refresh });
}

export function useClearMemory(agentId: string) {
  const api = useApi();
  const refresh = useRefresh(agentId);
  return useMutation({ mutationFn: () => api.delete(`/agents/${agentId}/memory`), onSuccess: refresh });
}

/** "Teach this" (FR-042): an owner note linked to a run or conversation, active at once. */
export function useTeachMemory(agentId: string) {
  const api = useApi();
  const refresh = useRefresh(agentId);
  return useMutation({ mutationFn: (body: MemoryTeach) => api.post(`/agents/${agentId}/memory/teach`, body, { schema: MemoryItemSchema }), onSuccess: refresh });
}
