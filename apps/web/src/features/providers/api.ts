import { ModelCatalogEntrySchema, ProviderCredentialSchema, ProviderDeleteResultSchema, type ProviderCreate } from "@nexus/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { useApi } from "../../app/providers";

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
    onSuccess: () => qc.invalidateQueries({ queryKey: PROVIDERS_KEY }),
  });
}

export function useVerifyProvider() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post(`/providers/${id}/verify`, undefined, { schema: ProviderCredentialSchema }),
    onSuccess: () => qc.invalidateQueries({ queryKey: PROVIDERS_KEY }),
  });
}

export function useDeleteProvider() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/providers/${id}`, { schema: ProviderDeleteResultSchema }),
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: PROVIDERS_KEY }), qc.invalidateQueries({ queryKey: ["agents"] })]),
  });
}
