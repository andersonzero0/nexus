import { EnvironmentDeleteResultSchema, EnvironmentDetailSchema, EnvironmentLogsSchema, EnvironmentSchema, EnvironmentSummarySchema, EnvironmentTemplateSchema, type EnvironmentCreateBody, type EnvironmentPatch } from "@nexus/contracts";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { z } from "zod";
import { useApi, useWs } from "../../app/providers";
import { invalidateAndSync } from "../../shared/sync/broadcast";

// The refetch after a mutation is NOT awaited by the mutation (a slow detail request must not keep a dialog open); the cache catches up.
// `detail` and `logs` share the `list` prefix, so invalidating the list also refreshes every open detail.
export const environmentKeys = {
  list: ["environments"] as const,
  templates: ["environment-templates"] as const,
  detail: (id: string) => ["environments", "detail", id] as const,
  logs: (id: string) => ["environments", "logs", id] as const,
};

export function useEnvironment(id: string | null) {
  const api = useApi();
  return useQuery({
    queryKey: environmentKeys.detail(id ?? ""),
    enabled: id !== null,
    queryFn: () => api.get(`/environments/${id ?? ""}`, { schema: EnvironmentDetailSchema }),
    // utilization is sampled by the server; keep the open detail fresh without a push channel per environment
    refetchInterval: (q) => (q.state.data?.status === "running" ? 5000 : false),
  });
}

export function useEnvironmentLogs(id: string, enabled: boolean, tail = 500) {
  const api = useApi();
  return useQuery({
    queryKey: environmentKeys.logs(id),
    enabled,
    queryFn: () => api.get(`/environments/${id}/logs`, { query: { tail }, schema: EnvironmentLogsSchema }),
    refetchInterval: enabled ? 5000 : false,
  });
}

export function useUpdateEnvironment() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: EnvironmentPatch }) => api.patch(`/environments/${id}`, body, { schema: EnvironmentSchema }),
    onSettled: () => { void invalidateAndSync(qc, environmentKeys.list); },
  });
}

/**
 * stop / restart / delete. When tasks are using the environment the server answers `409 CONFIRMATION_REQUIRED` (the
 * mutation fails with that ApiError; see `parseConfirmation`); repeating with its `confirmToken` proceeds.
 */
export function useLifecycleAction(action: "stop" | "restart" | "delete") {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, confirmToken }: { id: string; confirmToken?: string }): Promise<void> => {
      const query = confirmToken ? { confirmToken } : undefined;
      if (action === "delete") await api.delete(`/environments/${id}`, { ...(query ? { query } : {}), schema: EnvironmentDeleteResultSchema });
      else await api.post(`/environments/${id}/${action}`, undefined, { ...(query ? { query } : {}), schema: EnvironmentSchema });
    },
    onSettled: () => { void invalidateAndSync(qc, environmentKeys.list); },
  });
}

export function useEnvironments() {
  const api = useApi();
  return useQuery({ queryKey: environmentKeys.list, queryFn: () => api.get("/environments", { schema: z.array(EnvironmentSummarySchema) }) });
}

export function useEnvironmentTemplates() {
  const api = useApi();
  return useQuery({ queryKey: environmentKeys.templates, queryFn: () => api.get("/environment-templates", { schema: z.array(EnvironmentTemplateSchema) }) });
}

export function useCreateEnvironment() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: EnvironmentCreateBody) => api.post("/environments", body, { schema: EnvironmentSchema }),
    onSuccess: () => { void invalidateAndSync(qc, environmentKeys.list); },
  });
}

export function useEnvironmentAction(action: "start" | "stop") {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post(`/environments/${id}/${action}`, undefined, { schema: EnvironmentSchema }),
    onSettled: () => { void invalidateAndSync(qc, environmentKeys.list); },
  });
}

export function usePrepareTemplate() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post(`/environment-templates/${id}/prepare`, undefined, { schema: EnvironmentTemplateSchema }),
    onSettled: () => { void invalidateAndSync(qc, environmentKeys.templates); },
  });
}

const DeltaSchema = z.object({ type: z.string() });

/**
 * Which `environments` topic deltas must refetch what. Utilization deltas arrive every few seconds and carry no list
 * data, so they never trigger a refetch.
 */
export function invalidationFor(event: unknown): Array<readonly string[]> {
  const parsed = DeltaSchema.safeParse(event);
  if (!parsed.success) return [];
  switch (parsed.data.type) {
    case "environment.changed":
    case "environment.removed":
      return [environmentKeys.list];
    case "template.image_progress":
      return [environmentKeys.templates];
    default:
      return [];
  }
}

export function invalidateForEvent(qc: QueryClient, event: unknown): void {
  for (const key of invalidationFor(event)) void qc.invalidateQueries({ queryKey: key });
}

/** Keeps environment and template lists fresh from the `environments` topic (also refreshes on every (re)subscribe snapshot). */
export function useEnvironmentsLive(): void {
  const ws = useWs();
  const qc = useQueryClient();
  useEffect(
    () =>
      ws.subscribe(
        "environments",
        (event) => { invalidateForEvent(qc, event); },
        () => {
          void qc.invalidateQueries({ queryKey: environmentKeys.list });
          void qc.invalidateQueries({ queryKey: environmentKeys.templates });
        },
      ),
    [ws, qc],
  );
}
