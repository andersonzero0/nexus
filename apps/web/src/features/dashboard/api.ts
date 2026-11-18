import { DashboardSchema } from "@nexus/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useApi, useWs } from "../../app/providers";

export const DASHBOARD_KEY = ["dashboard"] as const;
const TOPICS = ["dashboard", "executions", "approvals", "environments", "resources"] as const;
const REFRESH_DEBOUNCE_MS = 250;

/** Agents have no realtime topic yet (same gap as the canvas, G1): a slow visible-tab refresh covers agent changes and any missed event. */
export const DASHBOARD_POLL_MS = 3000;

/** The platform at a glance (FR-060). Topics make it live (`useDashboardLive`); the poll only backs up what has no topic. */
export function useDashboard() {
  const api = useApi();
  return useQuery({ queryKey: DASHBOARD_KEY, refetchInterval: DASHBOARD_POLL_MS, queryFn: () => api.get("/dashboard", { schema: DashboardSchema }) });
}

/**
 * Any change that can move a number or a list arrives on one of these topics; a burst of them makes one refetch.
 * Mount it only while the overview is on screen: the socket shares one subscription per topic with the other views.
 */
export function useDashboardLive(): void {
  const ws = useWs();
  const qc = useQueryClient();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => { void qc.invalidateQueries({ queryKey: DASHBOARD_KEY }); }, REFRESH_DEBOUNCE_MS);
    };
    const offs = TOPICS.map((t) => ws.subscribe(t, refresh));
    return () => {
      clearTimeout(timer);
      for (const off of offs) off();
    };
  }, [ws, qc]);
}
