import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useWs } from "../../app/providers";
import { executionKeys } from "../executions/api";
import { captureKeys } from "./api";

/**
 * After the realtime connection comes back, refetch what was missed while it was down (the socket resumes from the
 * last seen seq, but the REST backfill also covers captures and the execution header). Transitions only: the first
 * report of the current state is not a reconnect.
 */
export function useBackfillOnReconnect(executionId: string): void {
  const ws = useWs();
  const qc = useQueryClient();
  useEffect(() => {
    let was = ws.state;
    return ws.onState((state) => {
      const reconnected = state === "open" && was !== "open" && was !== "connecting";
      was = state;
      if (!reconnected) return;
      void qc.invalidateQueries({ queryKey: executionKeys.events(executionId) });
      void qc.invalidateQueries({ queryKey: executionKeys.detail(executionId) });
      void qc.invalidateQueries({ queryKey: captureKeys.list(executionId) });
    });
  }, [ws, qc, executionId]);
}
