import { z } from "zod";
import { EnvironmentStateSchema } from "../environments/rest.js";
import { EXECUTION_EVENT_TYPES } from "../ws/events.js";
import { ApprovalRequestSchema } from "./approvals.js";
import { IsoDateTimeSchema } from "./common.js";
import { ExecutionSummarySchema } from "./executions.js";
import { ResourceStatusSchema } from "./resources.js";

/**
 * The four headline numbers (FR-060) plus the approvals count. Small on purpose: the `dashboard` topic pushes exactly this
 * object whenever executions, approvals or environments change, so every open view updates without a refetch.
 */
export const DashboardMetricsSchema = z.object({
  /** Executions started in the last 24 hours. */
  executions24h: z.number().int().nonnegative(),
  /** completed / (completed + failed + interrupted) among runs that ended in the last 24 h; null when none ended (cancelled runs do not count). */
  successRate24h: z.number().min(0).max(1).nullable(),
  activeExecutions: z.number().int().nonnegative(),
  runningEnvironments: z.number().int().nonnegative(),
  pendingApprovals: z.number().int().nonnegative(),
});
export type DashboardMetrics = z.infer<typeof DashboardMetricsSchema>;

/** One notable thing that happened (a failure, an approval request, a lost resource…), newest first. */
export const DashboardEventSchema = z.object({
  executionId: z.uuid(),
  seq: z.number().int().positive(),
  type: z.enum(EXECUTION_EVENT_TYPES as unknown as [string, ...string[]]),
  at: IsoDateTimeSchema,
  agent: z.object({ id: z.uuid(), name: z.string() }),
  /** Plain-language one-liner, built on the server from the event payload (already redacted). */
  summary: z.string(),
});
export type DashboardEvent = z.infer<typeof DashboardEventSchema>;

/** `GET /dashboard` (FR-060). */
export const DashboardSchema = z.object({
  metrics: DashboardMetricsSchema,
  agents: z.object({ total: z.number().int().nonnegative(), enabled: z.number().int().nonnegative(), disabled: z.number().int().nonnegative(), misconfigured: z.number().int().nonnegative() }),
  executions: z.object({
    active: z.array(ExecutionSummarySchema),
    recent: z.array(ExecutionSummarySchema),
    last24h: z.number().int().nonnegative(),
    successRate24h: z.number().min(0).max(1).nullable(),
  }),
  environments: z.object({
    running: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
    items: z.array(z.object({ id: z.uuid(), name: z.string(), status: EnvironmentStateSchema })),
  }),
  resources: z.object({ total: z.number().int().nonnegative(), byStatus: z.record(ResourceStatusSchema, z.number().int().nonnegative()) }),
  pendingApprovals: z.array(ApprovalRequestSchema),
  recentEvents: z.array(DashboardEventSchema),
});
export type Dashboard = z.infer<typeof DashboardSchema>;

/** `dashboard` topic deltas (websocket-protocol §topics). */
export const DashboardTopicEventSchema = z.object({ type: z.literal("dashboard.metrics"), metrics: DashboardMetricsSchema });
export type DashboardTopicEvent = z.infer<typeof DashboardTopicEventSchema>;
