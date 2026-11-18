import { AgentSchema, AgentSummarySchema, type Agent, type AgentSummary, type ApprovalPolicy, type EnvironmentDetail, type Grant, type ToolSummary } from "@nexus/contracts";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { z } from "zod";
import { useApi } from "../../../app/providers";
import { AGENTS_KEY, useTools } from "../../agents/api";
import { useApprovalPolicies } from "../../approvals/api";
import { useGrants } from "../../permissions/api";
import { environmentKeys, useEnvironmentTemplates, useEnvironments } from "../../environments/api";
import { useResources } from "../../resources/api";
import { EnvironmentDetailSchema } from "@nexus/contracts";
import { deriveConnections, type Connection } from "../model/bundles";
import { deriveBlocks } from "../model/graph";
import type { Block } from "../model/types";

/** Poll period for configuration lists without a WebSocket topic (gap G1, contracts/backend-usage.md). */
// 1 s, not 2: with no live channel for agents and grants (G1) a change waits up to one period plus the round trip, and SC-006 asks for ≤ 2 s in 95 % of cases.
export const CANVAS_POLL_MS = 1000;
const ENV_DETAIL_POLL_MS = 5000;

const visible = (): boolean => typeof document === "undefined" || document.visibilityState === "visible";

/** True while the tab is visible: polling stops in a background tab. */
function useTabVisible(): boolean {
  const [v, setV] = useState(visible);
  useEffect(() => {
    const on = (): void => {
      setV(visible());
    };
    document.addEventListener("visibilitychange", on);
    return () => {
      document.removeEventListener("visibilitychange", on);
    };
  }, []);
  return v;
}

export interface WorkspaceData {
  readonly blocks: readonly Block[];
  readonly agents: readonly AgentSummary[];
  /** Tool keys per agent id (from agent details); an agent whose detail is not loaded yet is absent. */
  readonly agentToolKeys: Readonly<Record<string, readonly string[]>>;
  readonly grants: readonly Grant[];
  readonly connections: readonly Connection[];
  readonly tools: readonly ToolSummary[];
  readonly policies: readonly ApprovalPolicy[];
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly error: unknown;
  /** True only when the lists behind the blocks were all fetched successfully (the reconcile/prune rule needs it). */
  readonly allFetched: boolean;
  readonly refetch: () => void;
}

/**
 * The ONLY module where canvas polling lives. `GET /agents` is polled every second while the canvas is mounted and the tab is visible;
 * agent details (for `modelSettings.effort`) are NOT polled — one query per agent keyed by its `updatedAt`, so a detail is refetched
 * only when that agent changed. Environments, templates and resources come from the shared cache and the WebSocket topics.
 */
export function useWorkspaceData(): WorkspaceData {
  const api = useApi();
  const tabVisible = useTabVisible();
  const agents = useQuery({
    queryKey: AGENTS_KEY,
    queryFn: () => api.get("/agents", { schema: z.array(AgentSummarySchema) }),
    refetchInterval: tabVisible ? CANVAS_POLL_MS : false,
  });
  // grants have no WebSocket topic either (G1b): same visible-only 2 s refetch; tools and policies come from the shared cache
  const grants = useGrants({ refetchInterval: tabVisible ? CANVAS_POLL_MS : false });
  const tools = useTools();
  const policies = useApprovalPolicies();
  const environments = useEnvironments();
  const templates = useEnvironmentTemplates();
  const resources = useResources();

  const agentList = agents.data ?? [];
  const details = useQueries({
    queries: agentList.map((a) => ({
      queryKey: [...AGENTS_KEY, "detail", a.id, a.updatedAt] as const,
      queryFn: (): Promise<Agent> => api.get(`/agents/${a.id}`, { schema: AgentSchema }),
      staleTime: Number.POSITIVE_INFINITY,
    })),
  });
  const envList = environments.data ?? [];
  const envDetails = useQueries({
    queries: envList.map((e) => ({
      queryKey: environmentKeys.detail(e.id),
      queryFn: (): Promise<EnvironmentDetail> => api.get(`/environments/${e.id}`, { schema: EnvironmentDetailSchema }),
      refetchInterval: tabVisible && e.status === "running" ? ENV_DETAIL_POLL_MS : false,
    })),
  });

  const effortKey = details.map((d) => d.data?.modelSettings.effort ?? "").join("|");
  const envKey = envDetails.map((d) => d.data?.utilization?.at ?? d.data?.updatedAt ?? "").join("|");
  const blocks = useMemo(() => {
    const efforts: Record<string, string> = {};
    agentList.forEach((a, i) => {
      const effort = details[i]?.data?.modelSettings.effort;
      if (effort) efforts[a.id] = effort;
    });
    const environmentDetails: Record<string, EnvironmentDetail> = {};
    envList.forEach((e, i) => {
      const d = envDetails[i]?.data;
      if (d) environmentDetails[e.id] = d;
    });
    return deriveBlocks({ agents: agentList, efforts, environments: envList, environmentDetails, templates: templates.data ?? [], resources: resources.data ?? [] });
    // details / envDetails are arrays rebuilt each render; their content is covered by effortKey / envKey
  }, [agents.data, environments.data, templates.data, resources.data, effortKey, envKey]);

  const agentNames = useMemo(() => Object.fromEntries(agentList.map((a) => [a.id, a.name])), [agents.data]);
  const connections = useMemo(() => deriveConnections({ grants: grants.data ?? [], blocks, policies: policies.data ?? [], agentNames }), [grants.data, blocks, policies.data, agentNames]);
  const toolKeyJson = JSON.stringify(details.map((d) => d.data?.toolKeys ?? null));
  const agentToolKeys = useMemo(() => {
    const out: Record<string, readonly string[]> = {};
    agentList.forEach((a, i) => {
      const keys = details[i]?.data?.toolKeys;
      if (keys) out[a.id] = keys;
    });
    return out;
  }, [agents.data, toolKeyJson]);

  const queries = [agents, environments, templates, resources, grants];
  return {
    blocks,
    agents: agentList,
    agentToolKeys,
    grants: grants.data ?? [],
    connections,
    tools: tools.data ?? [],
    policies: policies.data ?? [],
    isPending: queries.some((q) => q.isPending),
    isError: queries.some((q) => q.isError),
    error: queries.find((q) => q.isError)?.error ?? null,
    allFetched: queries.every((q) => q.isSuccess && !q.isRefetchError),
    refetch: () => {
      for (const q of queries) void q.refetch();
    },
  };
}
