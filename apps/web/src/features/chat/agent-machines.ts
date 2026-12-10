import { EnvironmentDetailSchema, type EnvironmentSummary } from "@nexus/contracts";
import { useQueries } from "@tanstack/react-query";
import { useApi } from "../../app/providers";
import { useAgentAccess } from "../agents/api";
import { environmentKeys, useEnvironments } from "../environments/api";

/**
 * The machines an agent can already work on: those whose desktop is among the resources it holds a grant on.
 * Read-only: choosing one for a chat never creates a grant.
 */
export function useMachinesOf(agentId: string | null): { machines: EnvironmentSummary[]; isPending: boolean } {
  const api = useApi();
  const access = useAgentAccess(agentId);
  const envs = useEnvironments();
  const details = useQueries({
    queries: (envs.data ?? []).map((e) => ({
      queryKey: environmentKeys.detail(e.id),
      queryFn: () => api.get(`/environments/${e.id}`, { schema: EnvironmentDetailSchema }),
    })),
  });
  const granted = new Set((access.data?.resources ?? []).map((r) => r.resource.id));
  const machines = (envs.data ?? []).filter((_, i) => details[i]?.data?.resources.some((r) => r.type === "desktop" && granted.has(r.id)) === true);
  return { machines, isPending: !!agentId && (access.isPending || envs.isPending || details.some((d) => d.isPending)) };
}
