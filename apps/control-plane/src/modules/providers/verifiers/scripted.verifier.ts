import type { ProviderVerifier, VerificationResult } from "./verifier.js";

export const SCRIPTED_MODEL_ID = "scripted-1";
export const SCRIPTED_SMALL_MODEL_ID = "scripted-small";
export const SCRIPTED_NOWINDOW_MODEL_ID = "scripted-nowindow";

/**
 * Deterministic, offline verifier for the scripted provider (dev/test only; registered under NEXUS_DEV_SCRIPTED_PROVIDER=1).
 * Spec 003: three models with different windows so the meter, the 60 % suggestion and the refusal can be tested offline.
 */
export class ScriptedVerifier implements ProviderVerifier {
  readonly kind = "scripted";

  verify(): Promise<VerificationResult> {
    return Promise.resolve({
      ok: true,
      models: [
        { modelId: SCRIPTED_MODEL_ID, displayName: "Scripted model", contextWindow: 32_768, contextWindowSource: "provider", maxOutputTokens: 4096 },
        { modelId: SCRIPTED_SMALL_MODEL_ID, displayName: "Scripted model (small window)", contextWindow: 2_000, contextWindowSource: "provider", maxOutputTokens: 1024 },
        { modelId: SCRIPTED_NOWINDOW_MODEL_ID, displayName: "Scripted model (unknown window)", contextWindow: null, contextWindowSource: null, maxOutputTokens: 1024 },
      ],
    });
  }
}
