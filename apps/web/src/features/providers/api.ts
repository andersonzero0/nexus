import { ModelCatalogEntrySchema, ProviderCredentialSchema, ProviderDeleteResultSchema, type PricingPatch, type ProviderCreate, type ProviderPatch, type VisionPatch } from "@nexus/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { useApi } from "../../app/providers";
import { invalidateAndSync } from "../../shared/sync/broadcast";

export const PROVIDERS_KEY = ["providers"] as const;

export function useProviders() {
  const api = useApi();
  return useQuery({ queryKey: PROVIDERS_KEY, queryFn: () => api.get("/providers", { schema: z.array(ProviderCredentialSchema) }) });
}

export function useProviderModels(providerId: string | null | undefined) {
  const api = useApi();
  return useQuery({
    queryKey: ["providers", providerId, "models"],
    enabled: !!providerId,
    queryFn: () => api.get(`/providers/${providerId ?? ""}/models`, { schema: z.array(ModelCatalogEntrySchema) }),
  });
}

export function useCreateProvider() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: ProviderCreate) => api.post("/providers", body, { schema: ProviderCredentialSchema }),
    onSuccess: () => invalidateAndSync(qc, PROVIDERS_KEY),
  });
}

export function useVerifyProvider() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post(`/providers/${id}/verify`, undefined, { schema: ProviderCredentialSchema }),
    onSuccess: () => invalidateAndSync(qc, PROVIDERS_KEY),
  });
}

export function useDeleteProvider() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/providers/${id}`, { schema: ProviderDeleteResultSchema }),
    onSuccess: () => invalidateAndSync(qc, PROVIDERS_KEY, ["agents"]),
  });
}

export function useUpdateProvider() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: ProviderPatch }) => api.patch(`/providers/${id}`, body, { schema: ProviderCredentialSchema }),
    onSuccess: () => invalidateAndSync(qc, PROVIDERS_KEY),
  });
}

/** Re-queries the provider for its models (`?refresh=true`); the catalog query of that provider is refreshed. */
export function useRefreshModels() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.get(`/providers/${id}/models`, { query: { refresh: true }, schema: z.array(ModelCatalogEntrySchema) }),
    onSuccess: (_models, id) => invalidateAndSync(qc, ["providers", id, "models"]),
  });
}

export function useSetModelPricing() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ providerId, modelId, body }: { providerId: string; modelId: string; body: PricingPatch }) =>
      api.patch(`/providers/${providerId}/models/${encodeURIComponent(modelId)}/pricing`, body, { schema: ModelCatalogEntrySchema }),
    onSuccess: (_entry, v) => invalidateAndSync(qc, ["providers", v.providerId, "models"]),
  });
}

/** The owner says whether a model sees images (image pipeline); a refresh of the catalog never overwrites it. */
export function useSetModelVision() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ providerId, modelId, body }: { providerId: string; modelId: string; body: VisionPatch }) =>
      api.patch(`/providers/${providerId}/models/${encodeURIComponent(modelId)}/vision`, body, { schema: ModelCatalogEntrySchema }),
    onSuccess: (_entry, v) => invalidateAndSync(qc, ["providers", v.providerId, "models"]),
  });
}
