import { AuditRecordSchema, ExecutionStepSchema, HistoryPageSchema, pageOf, ModelCaptureSchema, ToolInvocationSchema, ToolOutputSchema, type AuditQuery, type ExecutionState } from "@nexus/contracts";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { useApi } from "../../app/providers";
import { invalidateAndSync } from "../../shared/sync/broadcast";
import { executionKeys } from "../executions/api";

export interface HistoryFilter {
  readonly agentId?: string;
  readonly state?: ExecutionState;
  /** ISO instants; the page converts the day pickers (local start / end of day). */
  readonly from?: string;
  readonly to?: string;
}

export const historyKeys = {
  list: (f: HistoryFilter) => ["executions", "history", f] as const,
  steps: (id: string) => ["executions", "steps", id] as const,
  calls: (id: string) => ["executions", "tool-invocations", id] as const,
  audit: (q: Omit<AuditQuery, "limit" | "cursor">) => ["audit", q] as const,
};

const PAGE = 25;

/** Filtered history, newest first, loaded page by page (`nextCursor`): tasks and tool-using conversations (spec 003, `GET /history`). */
export function useHistory(filter: HistoryFilter, poll = false) {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: historyKeys.list(filter),
    refetchInterval: poll ? 10_000 : false,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => api.get("/history", { query: { limit: PAGE, ...filter, ...(pageParam ? { cursor: pageParam } : {}) }, schema: HistoryPageSchema }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

export function useExecutionSteps(id: string) {
  const api = useApi();
  return useQuery({ queryKey: historyKeys.steps(id), queryFn: () => api.get(`/executions/${id}/steps`, { schema: z.array(ExecutionStepSchema) }) });
}

export function useToolInvocations(id: string) {
  const api = useApi();
  return useQuery({ queryKey: historyKeys.calls(id), queryFn: () => api.get(`/executions/${id}/tool-invocations`, { schema: z.array(ToolInvocationSchema) }) });
}

export function useToolOutput(executionId: string, invocationId: string | null) {
  const api = useApi();
  return useQuery({
    queryKey: ["executions", "tool-output", executionId, invocationId],
    enabled: invocationId !== null,
    retry: false,
    queryFn: () => api.get(`/executions/${executionId}/tool-invocations/${invocationId ?? ""}/output`, { schema: ToolOutputSchema }),
  });
}

/** 404 (never kept, switched off, or expired) is a normal answer: the dialog explains it instead of showing an error. */
export function useModelCapture(executionId: string, stepId: string | null) {
  const api = useApi();
  return useQuery({
    queryKey: ["executions", "model-capture", executionId, stepId],
    enabled: stepId !== null,
    retry: false,
    queryFn: () => api.get(`/executions/${executionId}/steps/${stepId ?? ""}/model-capture`, { schema: ModelCaptureSchema }),
  });
}

export function useDeleteExecution() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/executions/${id}`),
    onSuccess: (_d, id) => {
      qc.removeQueries({ queryKey: executionKeys.detail(id) });
      return invalidateAndSync(qc, executionKeys.list, executionKeys.history);
    },
  });
}

export function useAuditRecords(q: Omit<AuditQuery, "limit" | "cursor">) {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: historyKeys.audit(q),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => api.get("/audit-records", { query: { limit: 50, ...q, ...(pageParam ? { cursor: pageParam } : {}) }, schema: pageOf(AuditRecordSchema) }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}
