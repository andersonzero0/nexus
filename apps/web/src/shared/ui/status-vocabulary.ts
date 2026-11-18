import type { AgentStatus, ApprovalRequest, EnvironmentState, ExecutionState, ProviderStatus, ResourceStatus } from "@nexus/contracts";
import type { StatusIconKey } from "./icons";

/**
 * One table per status domain (data-model §4, FR-006): value → { label, icon, tone }.
 * Labels equal the exact strings the UI rendered before the redesign — the us1–us5 E2E suite matches them with `exact: true`
 * ("running", "available", "waiting for approval", …). Capitalization is applied by CSS only.
 * Every value inside a domain has a distinct icon, so no status is told apart by colour alone.
 */
export type StatusTone = "active" | "attention" | "danger" | "success" | "progress" | "paused" | "neutral";
export interface StatusEntry {
  readonly label: string;
  readonly icon: StatusIconKey;
  readonly tone: StatusTone;
}

const e = (label: string, icon: StatusIconKey, tone: StatusTone): StatusEntry => ({ label, icon, tone });

export const EXECUTION_STATUS = {
  queued: e("queued", "clock", "neutral"),
  initializing: e("initializing", "loader", "progress"),
  running: e("running", "play", "active"),
  waiting_for_approval: e("waiting for approval", "attention", "attention"),
  paused: e("paused", "pause", "paused"),
  completed: e("completed", "check", "success"),
  failed: e("failed", "failed", "danger"),
  cancelled: e("cancelled", "cancelled", "neutral"),
  interrupted: e("interrupted", "interrupted", "danger"),
  /** Tool invocations whose result could not be confirmed ("outcome unknown"). */
  outcome_unknown: e("outcome unknown", "unknown", "danger"),
} as const satisfies Record<ExecutionState | "outcome_unknown", StatusEntry>;

export const ENVIRONMENT_STATUS = {
  creating: e("creating", "building", "progress"),
  starting: e("starting", "power", "progress"),
  running: e("running", "play", "active"),
  stopping: e("stopping", "stopping", "progress"),
  stopped: e("stopped", "stopped", "neutral"),
  restarting: e("restarting", "restarting", "progress"),
  failed: e("failed", "failed", "danger"),
  deleting: e("deleting", "deleting", "progress"),
} as const satisfies Record<EnvironmentState, StatusEntry>;

export const RESOURCE_STATUS = {
  available: e("available", "check", "success"),
  unavailable: e("unavailable", "unavailable", "neutral"),
  disconnected: e("disconnected", "disconnected", "danger"),
  unauthorized: e("unauthorized", "locked", "danger"),
} as const satisfies Record<ResourceStatus, StatusEntry>;

export const AGENT_STATUS = {
  enabled: e("enabled", "check", "success"),
  disabled: e("disabled", "cancelled", "neutral"),
  misconfigured: e("misconfigured", "warning", "attention"),
} as const satisfies Record<AgentStatus, StatusEntry>;

export const CONNECTION_STATUS = {
  active: e("active", "linked", "neutral"),
  unavailable: e("unavailable", "unlinked", "neutral"),
  busy: e("busy", "busy", "active"),
  asks_approval: e("asks approval", "attention", "attention"),
} as const satisfies Record<string, StatusEntry>;

export const APPROVAL_STATUS = {
  pending: e("Waiting for you", "stopping", "attention"),
  approved: e("Approved", "check", "success"),
  rejected: e("Rejected", "failed", "danger"),
  expired: e("Expired", "clock", "danger"),
  cancelled: e("Cancelled", "cancelled", "neutral"),
} as const satisfies Record<ApprovalRequest["status"], StatusEntry>;

export const PROVIDER_STATUS = {
  unverified: e("unverified", "unknown", "attention"),
  valid: e("valid", "verified", "success"),
  invalid: e("invalid", "failed", "danger"),
} as const satisfies Record<ProviderStatus, StatusEntry>;

/** Live-connection state of the app shell (WebSocket). */
export const SOCKET_STATUS = {
  online: e("online", "linked", "active"),
  connecting: e("connecting", "loader", "progress"),
  reconnecting: e("reconnecting", "restarting", "progress"),
  offline: e("offline", "disconnected", "danger"),
} as const satisfies Record<string, StatusEntry>;

export const STATUS_DOMAINS = {
  execution: EXECUTION_STATUS,
  environment: ENVIRONMENT_STATUS,
  resource: RESOURCE_STATUS,
  agent: AGENT_STATUS,
  connection: CONNECTION_STATUS,
  approval: APPROVAL_STATUS,
  provider: PROVIDER_STATUS,
  socket: SOCKET_STATUS,
} as const;
export type StatusDomain = keyof typeof STATUS_DOMAINS;
export type StatusValue<D extends StatusDomain> = keyof (typeof STATUS_DOMAINS)[D] & string;

/** Looks a status up; unknown values (a newer server) fall back to a neutral mark with the raw text, never a crash. */
export function statusEntry(domain: StatusDomain, value: string): StatusEntry {
  const table = STATUS_DOMAINS[domain] as Record<string, StatusEntry>;
  return table[value] ?? e(value.replaceAll("_", " "), "dashed", "neutral");
}
