import { useRef } from "react";
import { ApprovalIcon, ExecutionsIcon, MachineIcon } from "../../shared/ui/icons";
import { usePendingCount } from "../approvals/api";
import { useExecutions } from "../executions/api";
import { useExecutionsListLive } from "../executions/live-cache";
import type { Block } from "./model/types";

const ACTIVE = new Set(["queued", "initializing", "running", "waiting_for_approval", "paused"]);

const fire = (key: string): void => {
  window.dispatchEvent(new CustomEvent("nexus:canvas-jump", { detail: { key } }));
};

/**
 * Live counts of running tasks, pending approvals and machines that are up. Each one is a button that takes you to the matching
 * blocks (repeated presses go to the next one), so the numbers are also a way to navigate (FR-055).
 */
export function StatusStrip({ blocks }: { blocks: readonly Block[] }) {
  useExecutionsListLive();
  const executions = useExecutions();
  const pending = usePendingCount();
  const cursor = useRef({ tasks: 0, machines: 0 });

  const running = (executions.data?.items ?? []).filter((e) => ACTIVE.has(e.state));
  const runningAgents = [...new Set(running.map((e) => e.agent.id))].map((id) => `agent:${id}`).filter((k) => blocks.some((b) => b.key === k));
  const machines = blocks.filter((b) => b.kind === "environment");
  const up = machines.filter((b) => b.status === "running");

  const next = (which: "tasks" | "machines", keys: readonly string[]): void => {
    if (keys.length === 0) return;
    const i = cursor.current[which] % keys.length;
    cursor.current[which] = i + 1;
    const key = keys[i];
    if (key) fire(key);
  };
  const toApprovals = (): void => {
    const tray = document.querySelector<HTMLElement>('[data-testid="home-approvals"]');
    tray?.scrollIntoView({ block: "nearest" });
    tray?.querySelector<HTMLElement>("button, a")?.focus();
  };

  return (
    <div role="group" aria-label="Workspace status" data-testid="status-strip" className="nx-status-strip">
      <button type="button" className="nx-strip-item" data-testid="strip-tasks" onClick={() => { next("tasks", runningAgents); }}>
        <ExecutionsIcon size="sm" />
        <strong>{running.length}</strong> {running.length === 1 ? "task running" : "tasks running"}
      </button>
      <button type="button" className="nx-strip-item" data-testid="strip-approvals" onClick={toApprovals}>
        <ApprovalIcon size="sm" />
        <strong>{pending}</strong> {pending === 1 ? "approval waiting" : "approvals waiting"}
      </button>
      <button type="button" className="nx-strip-item" data-testid="strip-machines" onClick={() => { next("machines", up.map((b) => b.key)); }}>
        <MachineIcon size="sm" />
        <strong>{up.length}</strong> of <strong>{machines.length}</strong> {machines.length === 1 ? "machine up" : "machines up"}
      </button>
    </div>
  );
}
