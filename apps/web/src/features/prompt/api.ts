import {
  AgentPromptSettingsSchema, BasePromptVersionSchema, PromptPreviewSchema, PromptTestCreatedSchema, PromptTestViewSchema, RunPromptRecordSchema,
  type AgentPromptSettingsPatch, type PromptPreviewRequest, type PromptTestCreate, type PromptTestView, type RunPromptRecord,
} from "@nexus/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "../../app/providers";
import { ApiError } from "../../shared/api/client";

export const promptKeys = {
  run: (executionId: string) => ["prompt", "run", executionId] as const,
};

/** The prompt a run received. `null` = not recorded (the run started before spec 004). */
export function useRunPrompt(executionId: string, enabled = true) {
  const api = useApi();
  return useQuery<RunPromptRecord | null>({
    queryKey: promptKeys.run(executionId),
    enabled,
    queryFn: async () => {
      try {
        return await api.get(`/executions/${executionId}/prompt`, { schema: RunPromptRecordSchema });
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      }
    },
  });
}

// ---- Per-agent settings, base prompts, preview and Test (spec 004, US2) ---------------------------------------------------------

export const promptSettingsKeys = {
  settings: (agentId: string) => ["prompt", "settings", agentId] as const,
  base: (version: number | "current") => ["prompt", "base", version] as const,
  test: (id: string) => ["prompt", "test", id] as const,
};

export function useAgentPromptSettings(agentId: string) {
  const api = useApi();
  return useQuery({ queryKey: promptSettingsKeys.settings(agentId), queryFn: () => api.get(`/agents/${agentId}/prompt-settings`, { schema: AgentPromptSettingsSchema }) });
}

export function useSavePromptSettings(agentId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: AgentPromptSettingsPatch) => api.patch(`/agents/${agentId}/prompt-settings`, patch, { schema: AgentPromptSettingsSchema }),
    onSuccess: (next) => { qc.setQueryData(promptSettingsKeys.settings(agentId), next); },
  });
}

export function useDismissPromptNotice(agentId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post(`/agents/${agentId}/prompt-settings/dismiss-notice`, undefined, { schema: AgentPromptSettingsSchema }),
    onSuccess: (next) => { qc.setQueryData(promptSettingsKeys.settings(agentId), next); },
  });
}

export function useBasePrompt(version: number | "current", enabled = true) {
  const api = useApi();
  return useQuery({ queryKey: promptSettingsKeys.base(version), enabled, queryFn: () => api.get(`/base-prompts/${String(version)}`, { schema: BasePromptVersionSchema }) });
}

export function usePromptPreview(agentId: string) {
  const api = useApi();
  return useMutation({ mutationFn: (req: PromptPreviewRequest) => api.post(`/agents/${agentId}/prompt/preview`, req, { schema: PromptPreviewSchema }) });
}

export function useCreatePromptTests(agentId: string) {
  const api = useApi();
  return useMutation({ mutationFn: (body: PromptTestCreate) => api.post(`/agents/${agentId}/prompt/tests`, body, { schema: PromptTestCreatedSchema }) });
}

/** Polls one Test every second until it is done, failed or expired (a 404 = expired). */
export function usePromptTest(id: string | null) {
  const api = useApi();
  return useQuery<PromptTestView | null>({
    queryKey: promptSettingsKeys.test(id ?? "none"),
    enabled: id !== null,
    refetchInterval: (q) => (q.state.data === null || q.state.data?.state === "done" || q.state.data?.state === "failed" || q.state.data?.state === "expired" ? false : 1000),
    queryFn: async () => {
      try {
        return await api.get(`/prompt-tests/${id ?? ""}`, { schema: PromptTestViewSchema });
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      }
    },
  });
}
