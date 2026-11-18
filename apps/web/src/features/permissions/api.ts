import { GrantSchema, type Grant, type GrantCreate, type GrantPatch } from "@nexus/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { useApi } from "../../app/providers";
import { AGENTS_KEY } from "../agents/api";
import { resourceKeys } from "../resources/api";
import { invalidateAndSync } from "../../shared/sync/broadcast";


/** Active grants (everything the canvas draws as lines). */
export const grantKeys = { active: ["grants", "active"] as const };

export function useGrants(opts: { refetchInterval?: number | false } = {}) {
  const api = useApi();
  return useQuery({ queryKey: grantKeys.active, queryFn: () => api.get("/grants", { query: { active: "true" }, schema: z.array(GrantSchema) }), refetchInterval: opts.refetchInterval ?? false });
}

/** After any grant change, agent access views, the agent list and every resource view are stale (they share these prefixes). */
function useRefreshAccess(): () => Promise<unknown> {
  const qc = useQueryClient();
  return () => invalidateAndSync(qc, AGENTS_KEY, resourceKeys.list, grantKeys.active);
}

export function useCreateGrant() {
  const api = useApi();
  const refresh = useRefreshAccess();
  return useMutation({ mutationFn: (body: GrantCreate) => api.post("/grants", body, { schema: GrantSchema }), onSuccess: refresh });
}

export function usePatchGrant() {
  const api = useApi();
  const refresh = useRefreshAccess();
  return useMutation({ mutationFn: ({ id, body }: { id: string; body: GrantPatch }): Promise<Grant> => api.patch(`/grants/${id}`, body, { schema: GrantSchema }), onSuccess: refresh });
}

export function useRevokeGrant() {
  const api = useApi();
  const refresh = useRefreshAccess();
  return useMutation({ mutationFn: (id: string) => api.delete(`/grants/${id}`), onSuccess: refresh });
}
