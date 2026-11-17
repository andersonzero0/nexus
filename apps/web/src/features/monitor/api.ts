import { StreamSessionSchema, type StreamMode } from "@nexus/contracts";
import { useMutation } from "@tanstack/react-query";
import { useApi } from "../../app/providers";

/** `POST /environments/:id/stream/session`: the response also sets the path-scoped stream cookie the iframe needs. */
export function useStreamSession(environmentId: string) {
  const api = useApi();
  return useMutation({
    mutationFn: (mode: StreamMode) => api.post(`/environments/${environmentId}/stream/session`, { mode }, { schema: StreamSessionSchema }),
  });
}
