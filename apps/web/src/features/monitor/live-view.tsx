import { useCallback, useEffect, useRef, useState } from "react";
import { useApi } from "../../app/providers";
import { ErrorState, LoadingState } from "../../shared/ui/states";
import { STREAM_QUALITIES, fetchStreamStatus, useMonitoringQuality, useStreamSession } from "./api";
import { InputOverlay } from "./input-overlay";
import { TakeControlBar, useTakeControlState } from "./take-control";
import { FALLBACK_AFTER_MS, LIVENESS_POLL_MS, PHASE_TEXT, SCREENSHOT_POLL_MS, initialLiveState, nextLiveState, type LivePhase } from "./live-state";
import type { InputActivity } from "./monitor-model";

/** Samples the proxy's stream status once a second and folds it into the live / reconnecting / fallback phases. */
function useStreamLiveness(environmentId: string, enabled: boolean, epoch: number): LivePhase {
  const api = useApi();
  const [phase, setPhase] = useState<LivePhase>("starting");
  useEffect(() => {
    if (!enabled) return;
    let state = initialLiveState(Date.now());
    setPhase(state.phase);
    let stopped = false;
    const sample = async (): Promise<void> => {
      const connected = await fetchStreamStatus(api, environmentId).then((s) => s.connected, () => false);
      if (stopped) return;
      state = nextLiveState(state, { connected, now: Date.now() });
      setPhase(state.phase);
    };
    const timer = setInterval(() => { void sample(); }, LIVENESS_POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [api, environmentId, enabled, epoch]);
  return phase;
}

/** Polls `GET /environments/:id/screenshot` while the live stream is down; returns the newest image as an object URL. */
function useScreenshotFallback(environmentId: string, enabled: boolean): { url: string | null; failed: boolean } {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const current = useRef<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    const poll = async (): Promise<void> => {
      try {
        const res = await fetch(`/api/environments/${environmentId}/screenshot`, { credentials: "same-origin", cache: "no-store" });
        if (!res.ok) throw new Error(String(res.status));
        const next = URL.createObjectURL(await res.blob());
        if (stopped) {
          URL.revokeObjectURL(next);
          return;
        }
        if (current.current) URL.revokeObjectURL(current.current);
        current.current = next;
        setUrl(next);
        setFailed(false);
      } catch {
        if (!stopped) setFailed(true);
      }
    };
    void poll();
    const timer = setInterval(() => { void poll(); }, SCREENSHOT_POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
      if (current.current) URL.revokeObjectURL(current.current);
      current.current = null;
      setUrl(null);
    };
  }, [environmentId, enabled]);
  return { url, failed };
}

function QualitySelector({ onChanged }: { onChanged: () => void }) {
  const { quality, change } = useMonitoringQuality();
  return (
    <label className="flex items-center gap-2 text-sm">
      Quality
      <select
        value={quality ?? "balanced"}
        disabled={!quality || change.isPending}
        onChange={(e) => {
          change.mutate(e.target.value as (typeof STREAM_QUALITIES)[number], { onSuccess: onChanged });
        }}
        className="nx-field p-1"
      >
        {STREAM_QUALITIES.map((q) => (
          <option key={q} value={q}>
            {q}
          </option>
        ))}
      </select>
      {change.isError ? <span role="alert" className="text-[var(--nx-status-danger-ink)]">Could not change quality</span> : null}
    </label>
  );
}

/**
 * The live Selkies view: the control plane's stream proxy serves the stock client under `streamPath` (view mode), so the
 * page is same-origin and reaches the desktop only through the proxy. The stream starts on mount and ends on unmount.
 * While the stream is down the view says so and shows screenshots instead (FR-046); it returns to live by itself.
 *
 * Deliberately NOT sandboxed without `allow-same-origin`: the stream needs the login cookie, the path-scoped stream cookie
 * (SameSite=Strict) and a real `Origin` on its WebSocket, none of which an opaque-origin frame sends. The residual risk
 * (vendor script on the app origin) and its mitigations (path allowlist, CSP, CORP, GET-only) are in ADR-0006 7b.
 */
export function LiveView({ environmentId, desktopResourceId, input, resolution, compact = false }: { environmentId: string; desktopResourceId: string | null; input: InputActivity | null; resolution: { width: number; height: number } | null; compact?: boolean }) {
  const { mutate, data, error, isPending, reset } = useStreamSession(environmentId);
  const control = useTakeControlState(desktopResourceId);
  // The control stream exists only while the user holds the lease; handing back returns to the read-only view.
  const mode = control.held ? "control" : "view";
  const [epoch, setEpoch] = useState(0);
  const start = useCallback(() => { mutate(mode); }, [mutate, mode]);
  useEffect(() => {
    start();
    return reset;
  }, [environmentId, start, reset]);
  const restart = useCallback(() => {
    setEpoch((n) => n + 1);
    start();
  }, [start]);

  const ready = data !== undefined;
  const phase = useStreamLiveness(environmentId, ready, epoch);
  const shots = useScreenshotFallback(environmentId, ready && phase === "fallback");

  // The control bar stays available in every state: a failed stream must never leave the user unable to hand control back.
  // `compact` (the screen beside a chat) is view only: the bar shows only to hand control back when the user already holds it
  const bar = desktopResourceId && (!compact || control.held) ? <TakeControlBar desktopResourceId={desktopResourceId} state={control} /> : null;
  if (isPending) return <div className="flex flex-col gap-2">{bar}<LoadingState label={control.held ? "Opening control stream…" : "Opening live view…"} /></div>;
  if (error) return <div className="flex flex-col gap-2">{bar}<ErrorState error={error} title="Live view unavailable" onRetry={start} /></div>;
  if (!data) return null;
  return (
    <div className="flex flex-col gap-2">
      {bar}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <QualitySelector onChanged={restart} />
        {phase !== "live" ? (
          <p role="status" data-testid="live-phase" data-phase={phase} className="rounded-full border border-[var(--nx-status-attention)] px-2 py-0.5 text-sm">
            {PHASE_TEXT[phase]}
          </p>
        ) : null}
      </div>
      <div className="relative aspect-video w-full overflow-hidden rounded-[var(--nx-radius-md)] border border-[var(--nx-line)] bg-[var(--nx-surface-3)]" data-testid="live-view" data-phase={phase}>
        {/* Stays mounted in fallback so the stock client can reconnect on its own; hidden then, so screenshots are what is seen. */}
        <iframe key={`${data.token}:${String(epoch)}`} title={control.held ? "Live desktop (you are in control)" : "Live desktop view"} src={data.streamPath} referrerPolicy="no-referrer" className={`h-full w-full border-0 ${phase === "fallback" ? "invisible" : ""}`} />
        {phase === "fallback" ? (
          shots.url ? (
            <img src={shots.url} alt="Latest screenshot of the desktop" data-testid="screenshot-fallback" className="absolute inset-0 h-full w-full object-contain" />
          ) : (
            <p className="absolute inset-0 flex items-center justify-center text-sm text-[var(--nx-ink-1)]">{shots.failed ? "No screenshot available yet." : "Fetching a screenshot…"}</p>
          )
        ) : null}
        <InputOverlay input={input} resolution={resolution} />
      </div>
      {phase === "fallback" && shots.failed && shots.url ? <p role="alert" className="text-sm text-[var(--nx-status-danger-ink)]">Screenshots are not updating.</p> : null}
      <p className="sr-only">Live view falls back to screenshots after {String(FALLBACK_AFTER_MS / 1000)} seconds without a stream.</p>
    </div>
  );
}
