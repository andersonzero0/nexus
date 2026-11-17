import { STREAM_QUALITIES, StreamSessionSchema, UserSettingsSchema, VisualCaptureSchema, type StreamMode, type StreamQuality } from "@nexus/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { useApi } from "../../app/providers";

/** `POST /environments/:id/stream/session`: the response also sets the path-scoped stream cookie the iframe needs. */
export function useStreamSession(environmentId: string) {
  const api = useApi();
  return useMutation({
    mutationFn: (mode: StreamMode) => api.post(`/environments/${environmentId}/stream/session`, { mode }, { schema: StreamSessionSchema }),
  });
}

export const captureKeys = { list: (executionId: string) => ["executions", "captures", executionId] as const };

/** Visual captures of one execution; the monitor refetches when `visual.captured` events arrive. */
export function useExecutionCaptures(executionId: string) {
  const api = useApi();
  return useQuery({ queryKey: captureKeys.list(executionId), queryFn: () => api.get(`/executions/${executionId}/captures`, { schema: z.array(VisualCaptureSchema) }) });
}

export const captureImageUrl = (captureId: string): string => `/api/captures/${captureId}/image`;

const StreamStatusSchema = z.object({ connected: z.boolean() });

export function fetchStreamStatus(api: ReturnType<typeof useApi>, environmentId: string): Promise<{ connected: boolean }> {
  return api.get(`/environments/${environmentId}/stream/status`, { schema: StreamStatusSchema });
}

const SETTINGS_KEY = ["settings"] as const;

export function useMonitoringQuality() {
  const api = useApi();
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: SETTINGS_KEY, queryFn: () => api.get("/settings", { schema: UserSettingsSchema }) });
  const change = useMutation({
    mutationFn: (quality: StreamQuality) => api.patch("/settings", { monitoring_quality: quality }, { schema: UserSettingsSchema }),
    onSuccess: (next) => { qc.setQueryData(SETTINGS_KEY, next); },
  });
  return { quality: settings.data?.monitoring_quality, change };
}

export { STREAM_QUALITIES };
