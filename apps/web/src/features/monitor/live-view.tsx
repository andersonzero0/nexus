import { useEffect } from "react";
import { ErrorState, LoadingState } from "../../shared/ui/states";
import { useStreamSession } from "./api";
import { InputOverlay } from "./input-overlay";
import type { InputActivity } from "./monitor-model";

/**
 * The live Selkies view: the control plane's stream proxy serves the stock client under `streamPath` (view mode), so the
 * page is same-origin and reaches the desktop only through the proxy. The stream starts on mount and ends on unmount.
 *
 * Deliberately NOT sandboxed without `allow-same-origin`: the stream needs the login cookie, the path-scoped stream cookie
 * (SameSite=Strict) and a real `Origin` on its WebSocket, none of which an opaque-origin frame sends. The residual risk
 * (vendor script on the app origin) and its mitigations (path allowlist, CSP, CORP, GET-only) are in ADR-0006 7b.
 */
export function LiveView({ environmentId, input, resolution }: { environmentId: string; input: InputActivity | null; resolution: { width: number; height: number } | null }) {
  const { mutate, data, error, isPending, reset } = useStreamSession(environmentId);
  useEffect(() => {
    mutate("view");
    return reset;
  }, [environmentId, mutate, reset]);

  if (isPending) return <LoadingState label="Opening live view…" />;
  if (error) return <ErrorState error={error} title="Live view unavailable" onRetry={() => { mutate("view"); }} />;
  if (!data) return null;
  return (
    <div className="relative aspect-video w-full overflow-hidden rounded-[var(--nx-radius-md)] border border-separator bg-black" data-testid="live-view">
      <iframe key={data.token} title="Live desktop view" src={data.streamPath} referrerPolicy="no-referrer" className="h-full w-full border-0" />
      <InputOverlay input={input} resolution={resolution} />
    </div>
  );
}
