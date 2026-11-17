import { Button } from "@heroui/react";
import { useState } from "react";
import { ErrorState, LoadingState } from "../../shared/ui/states";
import { useEnvironmentLogs } from "./api";

/** The last 500 lines of the environment's container log (secrets already redacted by the server). Refreshes every 5 s while open. */
export function EnvironmentLogs({ environmentId }: { environmentId: string }) {
  const [open, setOpen] = useState(false);
  const logs = useEnvironmentLogs(environmentId, open);
  return (
    <section aria-labelledby="env-logs-title" className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 id="env-logs-title" className="text-base font-semibold">Logs</h3>
        <div className="flex gap-2">
          {open ? <Button size="sm" variant="secondary" isDisabled={logs.isFetching} onPress={() => { void logs.refetch(); }}>Refresh</Button> : null}
          <Button size="sm" variant="secondary" aria-expanded={open} onPress={() => { setOpen((o) => !o); }}>{open ? "Hide logs" : "Show logs"}</Button>
        </div>
      </div>
      {open ? (
        logs.isPending ? (
          <LoadingState label="Loading logs…" />
        ) : logs.isError ? (
          <ErrorState error={logs.error} title="Could not load the logs" onRetry={() => { void logs.refetch(); }} />
        ) : logs.data.lines.length === 0 ? (
          <p className="text-sm text-muted" data-testid="no-logs">No log lines yet.</p>
        ) : (
          <pre tabIndex={0} aria-label="Environment logs" data-testid="env-logs" className="max-h-72 overflow-auto rounded-[var(--nx-radius-md)] border border-separator bg-content2 p-3 text-xs">
            {logs.data.lines.join("\n")}
          </pre>
        )
      ) : null}
    </section>
  );
}
