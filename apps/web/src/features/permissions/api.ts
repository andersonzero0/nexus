import { GrantSchema, type Grant, type GrantCreate, type GrantPatch } from "@nexus/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useApi } from "../../app/providers";
import { AGENTS_KEY } from "../agents/api";
import { resourceKeys } from "../resources/api";


/** After any grant change, agent access views, the agent list and every resource view are stale (they share these prefixes). */
function useRefreshAccess(): () => Promise<unknown> {
  const qc = useQueryClient();
  return () => Promise.all([qc.invalidateQueries({ queryKey: AGENTS_KEY }), qc.invalidateQueries({ queryKey: resourceKeys.list })]);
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
