import { EnvironmentSchema, EnvironmentSummarySchema, EnvironmentTemplateSchema, type EnvironmentCreateBody } from "@nexus/contracts";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { z } from "zod";
import { useApi, useWs } from "../../app/providers";

export const environmentKeys = {
  list: ["environments"] as const,
  templates: ["environment-templates"] as const,
};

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
    onSuccess: () => qc.invalidateQueries({ queryKey: environmentKeys.list }),
  });
}

export function useEnvironmentAction(action: "start" | "stop") {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post(`/environments/${id}/${action}`, undefined, { schema: EnvironmentSchema }),
    onSettled: () => qc.invalidateQueries({ queryKey: environmentKeys.list }),
  });
}

export function usePrepareTemplate() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post(`/environment-templates/${id}/prepare`, undefined, { schema: EnvironmentTemplateSchema }),
    onSettled: () => qc.invalidateQueries({ queryKey: environmentKeys.templates }),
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
