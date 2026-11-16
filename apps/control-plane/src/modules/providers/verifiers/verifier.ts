export interface DiscoveredModel {
  readonly modelId: string;
  readonly displayName: string;
  readonly contextWindow?: number | null;
  readonly maxOutputTokens?: number | null;
}

export interface VerificationResult {
  readonly ok: boolean;
  /** Provider error, never containing the secret (the caller also redacts). */
  readonly reason?: string;
  readonly models: readonly DiscoveredModel[];
}

export interface VerifyInput {
  readonly baseUrl: string | null;
  readonly secret: string | null;
}

/** One verifier per provider kind: checks the credential and lists models (FR-010). */
export interface ProviderVerifier {
  readonly kind: string;
  verify(input: VerifyInput): Promise<VerificationResult>;
}

export const VERIFY_TIMEOUT_MS = 10_000;

export async function getJson(url: string, headers: Record<string, string>): Promise<{ status: number; body: unknown }> {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS), redirect: "error" });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

export const describeNetworkError = (e: unknown): string => {
  const msg = e instanceof Error ? (e.cause instanceof Error ? `${e.message}: ${e.cause.message}` : e.message) : String(e);
  return `endpoint unreachable (${msg})`;
};
