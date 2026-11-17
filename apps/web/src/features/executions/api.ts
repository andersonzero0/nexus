import { CancelResultSchema, ExecutionDetailSchema, PauseResultSchema, ExecutionEventSchema, ExecutionSummarySchema, pageOf } from "@nexus/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { useApi } from "../../app/providers";

export const executionKeys = {
  all: ["executions"] as const,
  list: ["executions", "list"] as const,
  detail: (id: string) => ["executions", "detail", id] as const,
  events: (id: string) => ["executions", "events", id] as const,
};

export function useExecutions() {
  const api = useApi();
  return useQuery({ queryKey: executionKeys.list, queryFn: () => api.get("/executions", { query: { limit: 50 }, schema: pageOf(ExecutionSummarySchema) }) });
}

export function useExecution(id: string) {
  const api = useApi();
  return useQuery({ queryKey: executionKeys.detail(id), queryFn: () => api.get(`/executions/${id}`, { schema: ExecutionDetailSchema }) });
}

export function useExecutionEvents(id: string) {
  const api = useApi();
  return useQuery({
    queryKey: executionKeys.events(id),
    queryFn: () => api.get(`/executions/${id}/events`, { query: { afterSeq: 0, limit: 1000 }, schema: z.array(ExecutionEventSchema) }),
  });
}

export function useCancelExecution(id: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post(`/executions/${id}/cancel`, undefined, { schema: CancelResultSchema }),
    onSuccess: () => qc.invalidateQueries({ queryKey: executionKeys.detail(id) }),
  });
}

/** Pause takes effect at the next step boundary; both calls refresh the detail so the control reflects the result. */
export function usePauseExecution(id: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post(`/executions/${id}/pause`, undefined, { schema: PauseResultSchema }),
    onSettled: () => qc.invalidateQueries({ queryKey: executionKeys.detail(id) }),
  });
}

export function useResumeExecution(id: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post(`/executions/${id}/resume`, undefined, { schema: PauseResultSchema }),
    onSettled: () => qc.invalidateQueries({ queryKey: executionKeys.detail(id) }),
  });
}
