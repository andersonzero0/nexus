import { HostOverviewSchema, HostResourceSchema, HostRevokeResultSchema, type HostFolderCreate, type HostTerminalCreate } from "@nexus/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useApi, useWs } from "../../app/providers";
import { invalidateAndSync } from "../../shared/sync/broadcast";
import { resourceKeys } from "../resources/api";

export const hostKeys = { all: ["host"] as const };
const POLL_MS = 5000;

/** `GET /host`: empty on a fresh install. Polled (the bridge status has no topic) and refreshed by the `resources` topic. */
export function useHostOverview() {
  const api = useApi();
  const ws = useWs();
  const qc = useQueryClient();
  useEffect(() => {
    const refresh = (): void => { void qc.invalidateQueries({ queryKey: hostKeys.all }); };
    return ws.subscribe("resources", refresh, refresh);
  }, [ws, qc]);
  return useQuery({ queryKey: hostKeys.all, queryFn: () => api.get("/host", { schema: HostOverviewSchema }), refetchInterval: POLL_MS });
}

const settle = (qc: ReturnType<typeof useQueryClient>) => async (): Promise<void> => {
  await invalidateAndSync(qc, hostKeys.all);
  await invalidateAndSync(qc, resourceKeys.list);
};

export function useEnableFolder() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({ mutationFn: (body: HostFolderCreate) => api.post("/host/folders", body, { schema: HostResourceSchema }), onSettled: settle(qc) });
}

export function useEnableTerminal() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({ mutationFn: (body: HostTerminalCreate) => api.post("/host/terminal", body, { schema: HostResourceSchema }), onSettled: settle(qc) });
}

/** Immediate revocation: the server answers with the agents that lost access. */
export function useRevokeHost() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({ mutationFn: (id: string) => api.delete(`/host/${id}`, { schema: HostRevokeResultSchema }), onSettled: settle(qc) });
}
