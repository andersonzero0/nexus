/** Provider kinds the runtime drives through the NEXUS step loop (the `scripted` kind is the local/test provider). */
export const DURABLE_PROVIDER_KINDS = ["anthropic", "openai_compatible", "scripted"] as const;

export interface PauseSupport {
  readonly supported: boolean;
  /** Shown instead of the pause control when `supported` is false (FR-017, FR-049). */
  readonly reason: string | null;
}

/**
 * FR-017: pause needs a mechanism with durable suspension. Every provider kind runs through NEXUS's own step loop, whose
 * state (transcript, step index, pending calls) is checkpointed at each step boundary, so a paused execution can be
 * resumed by any worker. An execution whose mechanism is unknown cannot promise that, so the control is withheld.
 */
export function pauseSupport(providerKind: string | null): PauseSupport {
  if (providerKind !== null && (DURABLE_PROVIDER_KINDS as readonly string[]).includes(providerKind)) return { supported: true, reason: null };
  return { supported: false, reason: "This execution's mechanism does not support durable suspension, so it cannot be paused. It can still be cancelled." };
}
