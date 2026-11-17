import { LifecycleConfirmationSchema, type EnvironmentPatch, type EnvironmentStats, type EnvironmentTemplate, type LifecycleConfirmation } from "@nexus/contracts";
import { ApiError } from "../../shared/api/client";

export type LifecycleAction = "stop" | "restart" | "delete";

/** The `409 CONFIRMATION_REQUIRED` of a lifecycle action, or undefined for any other error (FR-026). */
export function parseConfirmation(error: unknown): LifecycleConfirmation | undefined {
  if (!(error instanceof ApiError) || error.code !== "CONFIRMATION_REQUIRED") return undefined;
  const parsed = LifecycleConfirmationSchema.safeParse(error.context);
  return parsed.success ? parsed.data : undefined;
}

const VERB: Record<LifecycleAction, { title: string; confirm: string; effect: string }> = {
  stop: { title: "Stop this environment?", confirm: "Stop anyway", effect: "stopping it makes its resources unavailable" },
  restart: { title: "Restart this environment?", confirm: "Restart anyway", effect: "restarting it interrupts them for a moment" },
  delete: { title: "Delete this environment?", confirm: "Delete anyway", effect: "deleting it removes its desktop, files and resources for good" },
};

const RESOURCE_DELETE = { title: "Delete this resource?", confirm: "Delete anyway", effect: "deleting it removes it from the registry and revokes every agent's access to it" } as const;

export interface ConfirmationView {
  readonly title: string;
  readonly confirmLabel: string;
  /** One sentence: what is in use and what the action does to it. */
  readonly summary: string;
  readonly executions: ReadonlyArray<{ id: string; label: string }>;
  /** Agents that hold access and would lose it (delete only). */
  readonly agentsLosingAccess: readonly string[];
  readonly expiresAt: string;
}

/** Plain-language content of the confirmation dialog. */
export function describeConfirmation(action: LifecycleAction, c: LifecycleConfirmation): ConfirmationView {
  const n = c.affected.executions.length;
  const v = c.target.kind === "resource" ? RESOURCE_DELETE : VERB[action];
  return {
    title: v.title,
    confirmLabel: v.confirm,
    summary: `${String(n)} ${n === 1 ? "task is" : "tasks are"} using ${c.target.name}; ${v.effect}. They are told the resource became unavailable.`,
    executions: c.affected.executions.map((e) => ({ id: e.id, label: `${e.agentName} (${e.state.replaceAll("_", " ")})` })),
    agentsLosingAccess: action === "delete" ? c.affected.agents.map((a) => a.name) : [],
    expiresAt: c.expiresAt,
  };
}

export interface EditFormValues {
  name: string;
  cpuCores: string;
  memoryMb: string;
  resolution: string;
}

export const resolutionLabel = (r: { width: number; height: number } | null): string => (r ? `${String(r.width)}×${String(r.height)}` : "default");
export const memoryLabel = (mb: number): string => (mb >= 1024 ? `${String(Math.round((mb / 1024) * 10) / 10)} GB` : `${String(mb)} MB`);

interface Current {
  readonly name: string;
  readonly cpuCores: number;
  readonly memoryMb: number;
  readonly resolution: { width: number; height: number } | null;
}

export function editDefaults(env: Current): EditFormValues {
  return { name: env.name, cpuCores: String(env.cpuCores), memoryMb: String(env.memoryMb), resolution: resolutionLabel(env.resolution) };
}

/**
 * Validates the edit form against the template bounds and returns ONLY what changed (an unchanged form is `{ body: {} }`).
 * CPU, memory and resolution apply on the next start; the name applies at once.
 */
export function buildPatchBody(template: EnvironmentTemplate, current: Current, v: EditFormValues): { body: EnvironmentPatch; paramsChanged: boolean } | { errors: Partial<Record<keyof EditFormValues, string>> } {
  const { params } = template.manifest;
  const errors: Partial<Record<keyof EditFormValues, string>> = {};
  const name = v.name.trim();
  if (!name) errors.name = "Name is required.";
  else if (name.length > 80) errors.name = "Name must be at most 80 characters.";
  const cpu = Number(v.cpuCores);
  if (!Number.isFinite(cpu) || cpu < params.cpuCores.min || cpu > params.cpuCores.max) errors.cpuCores = `CPU cores must be between ${String(params.cpuCores.min)} and ${String(params.cpuCores.max)}.`;
  const mem = Number(v.memoryMb);
  if (!Number.isInteger(mem) || mem < params.memoryMb.min || mem > params.memoryMb.max) errors.memoryMb = `Memory must be between ${String(params.memoryMb.min)} and ${String(params.memoryMb.max)} MB.`;
  const resolution = params.resolution.allowed.find((r) => resolutionLabel(r) === v.resolution) ?? (v.resolution === "default" && current.resolution === null ? null : undefined);
  if (resolution === undefined) errors.resolution = "Choose one of the supported resolutions.";
  if (Object.keys(errors).length > 0 || resolution === undefined) return { errors };
  const body: EnvironmentPatch = {};
  if (name !== current.name) body.name = name;
  if (cpu !== current.cpuCores) body.cpuCores = cpu;
  if (mem !== current.memoryMb) body.memoryMb = mem;
  if (resolution && (current.resolution?.width !== resolution.width || current.resolution.height !== resolution.height)) body.resolution = resolution;
  return { body, paramsChanged: body.cpuCores !== undefined || body.memoryMb !== undefined || body.resolution !== undefined };
}

export interface Gauge {
  readonly label: string;
  readonly valueText: string;
  /** 0–100 */
  readonly percent: number;
}

/** CPU and memory gauges, or `undefined` when the runtime reports nothing (shown as an explicit "unavailable", FR-024). */
export function utilizationGauges(stats: EnvironmentStats | null, cpuCores: number): Gauge[] | undefined {
  if (!stats) return undefined;
  const cpuPercent = cpuCores > 0 ? Math.min(100, (stats.cpuPercent / (cpuCores * 100)) * 100) : 0;
  const memPercent = stats.memoryLimitBytes > 0 ? Math.min(100, (stats.memoryBytes / stats.memoryLimitBytes) * 100) : 0;
  const gb = (b: number): string => `${(b / 1024 / 1024 / 1024).toFixed(1)} GB`;
  return [
    { label: "CPU", valueText: `${stats.cpuPercent.toFixed(0)}% of ${String(cpuCores)} ${cpuCores === 1 ? "core" : "cores"}`, percent: Math.round(cpuPercent) },
    { label: "Memory", valueText: `${gb(stats.memoryBytes)} of ${gb(stats.memoryLimitBytes)}`, percent: Math.round(memPercent) },
  ];
}
