export type LivePhase = "starting" | "live" | "reconnecting" | "fallback";

/** Liveness is sampled every second; with this threshold the fallback shows within ~4.5 s of a lost stream (SC-005: 5 s). */
export const LIVENESS_POLL_MS = 1000;
export const FALLBACK_AFTER_MS = 3000;
export const SCREENSHOT_POLL_MS = 2000;

export interface LiveState {
  readonly phase: LivePhase;
  readonly connectedOnce: boolean;
  /** When the stream was last seen down (or when the view opened without a stream yet); null while connected. */
  readonly downSince: number | null;
}

export const initialLiveState = (now: number): LiveState => ({ phase: "starting", connectedOnce: false, downSince: now });

/** One liveness sample in, next state out. A stream that never came up and one that dropped fall back after the same wait. */
export function nextLiveState(prev: LiveState, sample: { connected: boolean; now: number }): LiveState {
  if (sample.connected) return { phase: "live", connectedOnce: true, downSince: null };
  const downSince = prev.downSince ?? sample.now;
  const phase: LivePhase = sample.now - downSince >= FALLBACK_AFTER_MS ? "fallback" : prev.connectedOnce ? "reconnecting" : "starting";
  return { phase, connectedOnce: prev.connectedOnce, downSince };
}

export const PHASE_TEXT: Record<Exclude<LivePhase, "live">, string> = {
  starting: "Connecting to live view…",
  reconnecting: "Reconnecting…",
  fallback: "Live view unavailable — showing screenshots",
};
