import type { ApprovalPolicy, ApprovalRequest } from "@nexus/contracts";
import { CAPABILITY_CATALOG, type CapabilityDefinition } from "@nexus/contracts";

/** Milliseconds until a request expires; `null` = it never expires. Negative = already past. */
export function remainingMs(expiresAt: string | null, now: number): number | null {
  return expiresAt === null ? null : Date.parse(expiresAt) - now;
}

/** Plain-language countdown shown on a pending request (FR-043: an unanswered request counts as a rejection). */
export function describeRemaining(ms: number | null): string {
  if (ms === null) return "Does not expire";
  if (ms <= 0) return "Expired: counts as rejected";
  const s = Math.ceil(ms / 1000);
  if (s < 60) return `Expires in ${String(s)} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `Expires in ${String(m)} min ${String(s % 60)} s`;
  const h = Math.floor(m / 60);
  return h < 48 ? `Expires in ${String(h)} h ${String(m % 60)} min` : `Expires in ${String(Math.floor(h / 24))} days`;
}

/** Highlights a request that is about to lapse (under a minute). */
export const isUrgent = (ms: number | null): boolean => ms !== null && ms > 0 && ms < 60_000;

const PARAMS_LIMIT = 4000;

/** The masked parameters as the user will read them: pretty JSON, capped so a huge payload cannot flood the page. */
export function formatParams(paramsMasked: unknown): string {
  if (paramsMasked === undefined || paramsMasked === null) return "No parameters";
  let text: string;
  try {
    text = typeof paramsMasked === "string" ? paramsMasked : JSON.stringify(paramsMasked, null, 2);
  } catch {
    return "Parameters cannot be shown";
  }
  return text.length > PARAMS_LIMIT ? `${text.slice(0, PARAMS_LIMIT)}\n…(${String(text.length - PARAMS_LIMIT)} more characters)` : text;
}

/** Oldest first: the request closest to lapsing (or the one the agent has waited on longest) comes first. */
export const sortPending = (list: readonly ApprovalRequest[]): ApprovalRequest[] => [...list].sort((a, b) => (a.requestedAt < b.requestedAt ? -1 : a.requestedAt > b.requestedAt ? 1 : 0));

export const STATUS_LABEL: Record<ApprovalRequest["status"], string> = { pending: "Waiting for you", approved: "Approved", rejected: "Rejected", expired: "Expired", cancelled: "Cancelled" };
export const STATUS_TONE: Record<ApprovalRequest["status"], "neutral" | "success" | "danger" | "warning"> = { pending: "warning", approved: "success", rejected: "danger", expired: "danger", cancelled: "neutral" };

export const OUTCOME_LABEL: Record<NonNullable<ApprovalRequest["outcome"]>, string> = {
  executed_succeeded: "Ran and succeeded",
  executed_failed: "Ran and failed",
  not_executed: "Did not run",
};

const capability = (key: string): CapabilityDefinition | undefined => (CAPABILITY_CATALOG as readonly CapabilityDefinition[]).find((c) => c.key === key);

/** What a policy row says, in one line. */
export function describePolicy(p: Pick<ApprovalPolicy, "capabilityKey" | "requiresApproval" | "expiryS" | "isDefault">): string {
  const base = p.requiresApproval ? "Ask me first" : "Run without asking";
  const expiry = p.requiresApproval && p.expiryS !== null ? ` · lapses after ${describeSeconds(p.expiryS)}` : "";
  const def = capability(p.capabilityKey);
  const hint = def && p.requiresApproval === def.defaultRequiresApproval ? " (built-in default)" : "";
  return `${base}${expiry}${hint}`;
}

export function describeSeconds(s: number): string {
  if (s < 60) return `${String(s)} s`;
  if (s < 3600) return `${String(Math.round(s / 60))} min`;
  if (s < 172_800) return `${String(Math.round(s / 3600))} h`;
  return `${String(Math.round(s / 86_400))} days`;
}

/** Expiry choices offered in the UI; `null` = never. */
export const EXPIRY_CHOICES: ReadonlyArray<{ label: string; value: number | null }> = [
  { label: "Never expires", value: null },
  { label: "1 minute", value: 60 },
  { label: "5 minutes", value: 300 },
  { label: "1 hour", value: 3600 },
  { label: "24 hours", value: 86_400 },
];

/** Capabilities a policy can be set for, grouped for the picker (only types with something to approve). */
export function policyCapabilities(): CapabilityDefinition[] {
  return [...(CAPABILITY_CATALOG as readonly CapabilityDefinition[])].filter((c) => c.milestone !== "M3" || c.defaultRequiresApproval || c.access === "write");
}
