import type { EnvironmentSummary } from "@nexus/contracts";

/** Which controls a machine block offers in each state (FR-020). All are off while the machine is changing state. */
export interface MachineActionState {
  readonly start: boolean;
  readonly stop: boolean;
  readonly restart: boolean;
  readonly edit: boolean;
  readonly delete: boolean;
  /** The machine is moving between states: no control is offered and the block says so. */
  readonly transitioning: boolean;
}

const TRANSITIONING: ReadonlySet<EnvironmentSummary["status"]> = new Set(["creating", "starting", "stopping", "restarting", "deleting"]);

export function machineActions(status: EnvironmentSummary["status"], busy = false): MachineActionState {
  const transitioning = TRANSITIONING.has(status);
  const idle = !transitioning && !busy;
  return {
    start: idle && (status === "stopped" || status === "failed"),
    stop: idle && status === "running",
    restart: idle && status === "running",
    edit: idle && (status === "running" || status === "stopped" || status === "failed"),
    delete: idle && (status === "running" || status === "stopped" || status === "failed"),
    transitioning,
  };
}
