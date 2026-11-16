import type { ProviderVerifier, VerificationResult } from "./verifier.js";

export const SCRIPTED_MODEL_ID = "scripted-1";

/** Deterministic, offline verifier for the scripted provider (dev/test only; registered under NEXUS_DEV_SCRIPTED_PROVIDER=1). */
export class ScriptedVerifier implements ProviderVerifier {
  readonly kind = "scripted";

  verify(): Promise<VerificationResult> {
    return Promise.resolve({ ok: true, models: [{ modelId: SCRIPTED_MODEL_ID, displayName: "Scripted model", contextWindow: 32_768, maxOutputTokens: 4096 }] });
  }
}
