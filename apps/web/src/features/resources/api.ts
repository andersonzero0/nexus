import { ResourceSummarySchema } from "@nexus/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { z } from "zod";
import { useApi, useWs } from "../../app/providers";

export const resourceKeys = { list: ["resources"] as const };

export function useResources() {
  const api = useApi();
  return useQuery({ queryKey: resourceKeys.list, queryFn: () => api.get("/resources", { schema: z.array(ResourceSummarySchema) }) });
}

/** Keeps the registry fresh from the `resources` topic. */
export function useResourcesLive(): void {
  const ws = useWs();
  const qc = useQueryClient();
  useEffect(
    () =>
      ws.subscribe(
        "resources",
        () => { void qc.invalidateQueries({ queryKey: resourceKeys.list }); },
        () => { void qc.invalidateQueries({ queryKey: resourceKeys.list }); },
      ),
    [ws, qc],
  );
}
