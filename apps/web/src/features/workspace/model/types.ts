import type { ResourceSummary, AgentSummary, EnvironmentSummary } from "@nexus/contracts";
import type { BlockKey } from "./arrangement-schema";

/**
 * View models of the canvas (data-model §2). Derived on the client from REST/WS data; never a source of truth and never persisted.
 * UI says "Machine"; data identifiers say `environment` (data-model "Terminology").
 */
export type BlockKind = "agent" | "environment" | "resource";

export interface ResourcePort {
  readonly resourceId: string;
  readonly type: ResourceSummary["type"];
  readonly name: string;
  readonly status: ResourceSummary["status"];
  readonly exclusive: boolean;
  /** Some live execution is using it right now (filled by US5 from execution data). */
  readonly inUse: boolean;
  readonly heldByUser: boolean;
  readonly pendingApprovals: number;
  readonly a11yLabel: string;
}

interface BlockBase {
  readonly key: BlockKey;
  readonly id: string;
  readonly name: string;
  readonly a11yLabel: string;
}
export interface AgentBlock extends BlockBase {
  readonly kind: "agent";
  readonly status: AgentSummary["status"];
  readonly statusReasons: readonly string[];
  readonly model: string | null;
  readonly effort: string | null;
  readonly providerLabel: string | null;
}
export interface EnvironmentBlock extends BlockBase {
  readonly kind: "environment";
  readonly status: EnvironmentSummary["status"];
  readonly statusReason: string | null;
  /** Template name plus the base image tag, e.g. "Linux desktop (debiantrixie)". */
  readonly os: string;
  readonly cpuCores: number;
  readonly memoryMb: number;
  /** Live use; `null` ⇒ "unavailable" — never shown as 0 (FR-042). */
  readonly cpuPercent: number | null;
  readonly memoryUsedMb: number | null;
  readonly ports: readonly ResourcePort[];
}
export interface ResourceBlock extends BlockBase {
  readonly kind: "resource";
  readonly type: ResourceSummary["type"];
  readonly status: ResourceSummary["status"];
  readonly originKind: ResourceSummary["originKind"];
  readonly exclusive: boolean;
}
export type Block = AgentBlock | EnvironmentBlock | ResourceBlock;
