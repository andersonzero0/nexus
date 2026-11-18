import { ControlLeaseSchema, ManualResourceDeleteResultSchema, ResourceDetailSchema, ResourceSummarySchema, type ManualResourceCreate, type ResourcePatch } from "@nexus/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { z } from "zod";
import { useApi, useWs } from "../../app/providers";
import { invalidateAndSync } from "../../shared/sync/broadcast";

// `detail` shares the `list` prefix, so invalidating the list also refreshes every open detail.
export const resourceKeys = { list: ["resources"] as const, detail: (id: string) => ["resources", "detail", id] as const };

export function useResources() {
  const api = useApi();
  return useQuery({ queryKey: resourceKeys.list, queryFn: () => api.get("/resources", { schema: z.array(ResourceSummarySchema) }) });
}

/** Keeps the registry fresh from the `resources` topic. */
export function useResourcesLive(): void {
  const ws = useWs();
  const qc = useQueryClient();
  useEffect(
    () =>
      ws.subscribe(
        "resources",
        () => { void qc.invalidateQueries({ queryKey: resourceKeys.list }); },
        () => { void qc.invalidateQueries({ queryKey: resourceKeys.list }); },
      ),
    [ws, qc],
  );
}

export function useResource(id: string | null) {
  const api = useApi();
  return useQuery({ queryKey: resourceKeys.detail(id ?? ""), enabled: id !== null, queryFn: () => api.get(`/resources/${id ?? ""}`, { schema: ResourceDetailSchema }) });
}

/** User take-control of a desktop/browser (FR-048): the lease holds the whole environment's screen for the user. */
export function useControlLease(resourceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  const settled = (): Promise<void> => invalidateAndSync(qc, resourceKeys.list);
  const take = useMutation({ mutationFn: () => api.post(`/resources/${resourceId}/control`, undefined, { schema: ControlLeaseSchema }), onSettled: settled });
  const release = useMutation({ mutationFn: () => api.delete(`/resources/${resourceId}/control`), onSettled: settled });
  return { take, release };
}

export function useCreateManualResource() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: ManualResourceCreate) => api.post("/resources", body, { schema: ResourceSummarySchema }),
    onSettled: () => invalidateAndSync(qc, resourceKeys.list),
  });
}

export function useUpdateResource() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: ResourcePatch }) => api.patch(`/resources/${id}`, body, { schema: ResourceSummarySchema }),
    onSettled: () => invalidateAndSync(qc, resourceKeys.list),
  });
}

/** Deleting a manual resource; tasks using it make the server ask for a confirmation first (`409 CONFIRMATION_REQUIRED`). */
export function useDeleteResource() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, confirmToken }: { id: string; confirmToken?: string }) => api.delete(`/resources/${id}`, { ...(confirmToken ? { query: { confirmToken } } : {}), schema: ManualResourceDeleteResultSchema }),
    onSettled: () => invalidateAndSync(qc, resourceKeys.list),
  });
}
