import {
  ApprovalPolicySchema,
  ApprovalRequestSchema,
  type ApprovalDecision,
  type ApprovalListQuery,
  type ApprovalPolicyCreate,
  type ApprovalPolicyPatch,
} from "@nexus/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { z } from "zod";
import { useApi, useWs } from "../../app/providers";
import { executionKeys } from "../executions/api";

// Every approval query shares the `all` prefix, so one invalidation refreshes lists, history and per-execution panels.
export const approvalKeys = {
  all: ["approvals"] as const,
  list: (q: ApprovalListQuery) => ["approvals", "list", q] as const,
  policies: ["approvals", "policies"] as const,
};

export function useApprovals(q: ApprovalListQuery = {}) {
  const api = useApi();
  return useQuery({
    queryKey: approvalKeys.list(q),
    queryFn: () => api.get("/approvals", { query: { ...q }, schema: z.array(ApprovalRequestSchema) }),
  });
}

/**
 * Keeps every approval view fresh from the `approvals` topic (pushed, so a new request appears within the 2 s target).
 * Subscribe ONCE (the app layout does): the socket keeps one handler per topic.
 */
export function useApprovalsLive(): void {
  const ws = useWs();
  const qc = useQueryClient();
  useEffect(() => {
    const refresh = (): void => {
      void qc.invalidateQueries({ queryKey: approvalKeys.all });
    };
    return ws.subscribe("approvals", refresh, refresh);
  }, [ws, qc]);
}

/** Number of requests waiting for the user (nav badge). */
export function usePendingCount(): number {
  return useApprovals({ status: "pending" }).data?.length ?? 0;
}

export function useDecideApproval() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, decision, note }: { id: string; decision: "approve" | "reject"; note?: string }) => {
      const body: ApprovalDecision = note ? { note } : {};
      return api.post(`/approvals/${id}/${decision}`, body, { schema: ApprovalRequestSchema });
    },
    onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: approvalKeys.all }), qc.invalidateQueries({ queryKey: executionKeys.all })]),
  });
}

export function useApprovalPolicies() {
  const api = useApi();
  return useQuery({ queryKey: approvalKeys.policies, queryFn: () => api.get("/approval-policies", { schema: z.array(ApprovalPolicySchema) }) });
}

export function useCreatePolicy() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: ApprovalPolicyCreate) => api.post("/approval-policies", body, { schema: ApprovalPolicySchema }),
    onSuccess: () => qc.invalidateQueries({ queryKey: approvalKeys.policies }),
  });
}

export function usePatchPolicy() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: ApprovalPolicyPatch }) => api.patch(`/approval-policies/${id}`, body, { schema: ApprovalPolicySchema }),
    onSuccess: () => qc.invalidateQueries({ queryKey: approvalKeys.policies }),
  });
}

export function useDeletePolicy() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/approval-policies/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: approvalKeys.policies }),
  });
}
