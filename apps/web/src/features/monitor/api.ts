import { StreamSessionSchema, VisualCaptureSchema, type StreamMode } from "@nexus/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";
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
