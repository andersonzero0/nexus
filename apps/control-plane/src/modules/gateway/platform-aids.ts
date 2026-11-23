import type { ToolManifestEntry } from "@nexus/contracts";
import { ToolExecutionError } from "./global-tools/global-tools.js";

/** What an aid executor may know about the run. Aids touch no adapter and no resource: they read platform records only. */
export interface PlatformAidContext {
  readonly executionId: string;
  readonly agentId: string;
  readonly ownerId: string;
}

/** Result of an aid: the text the model sees, and optionally tool keys added to the run (only `tools.find` does that). */
export interface PlatformAidResult {
  readonly text: string;
  /** Only `tools.find`: the tools to offer from the next step, in their model-facing form. */
  readonly addedTools?: readonly ToolManifestEntry[];
}

export type PlatformAidExecutor = (input: Record<string, unknown>, ctx: PlatformAidContext) => Promise<PlatformAidResult>;

const executors = new Map<string, PlatformAidExecutor>();

/** Registers the executor of a platform aid (`tools.find`, `output.read`, `resources.list`). Each story adds its own. */
export function registerPlatformAid(key: string, executor: PlatformAidExecutor): void {
  executors.set(key, executor);
}

export function platformAidExecutor(key: string): PlatformAidExecutor | undefined {
  return executors.get(key);
}

export function requirePlatformAid(key: string): PlatformAidExecutor {
  const e = executors.get(key);
  if (!e) throw new ToolExecutionError("TOOL_UNAVAILABLE", `No executor is registered for ${key}`);
  return e;
}
