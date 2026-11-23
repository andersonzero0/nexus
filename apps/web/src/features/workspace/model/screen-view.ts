import type { Connection } from "./bundles";
import type { Block, EnvironmentBlock } from "./types";

/** Panel width from which chat and screen sit side by side instead of stacked. */
export const SPLIT_MIN_WIDTH = 700;

export type ScreenLayout = "stacked" | "split" | "maximized";

export const screenLayout = (panelWidth: number, maximized: boolean): ScreenLayout => (maximized ? "maximized" : panelWidth >= SPLIT_MIN_WIDTH ? "split" : "stacked");

/** Running machines with a desktop that the agent is connected to: the screens worth showing next to its chat. */
export function pickScreenMachines(blocks: readonly Block[], connections: readonly Connection[], agentId: string): EnvironmentBlock[] {
  const ids = new Set(connections.flatMap((c) => (c.agentId === agentId && c.target.kind === "environment" ? [c.target.environmentId] : [])));
  return blocks.filter((b): b is EnvironmentBlock => b.kind === "environment" && ids.has(b.id) && b.status === "running" && b.ports.some((p) => p.type === "desktop"));
}
