import type { AgentSummary, ToolSummary } from "@nexus/contracts";
import { ApiError } from "../../../shared/api/client";
import type { Connection } from "./bundles";

/**
 * Client-side pre-checks for drawing a line. They are UX only and strictly stricter than nothing: the server is the authority
 * (FR-035, constitution III) and may still refuse. Messages are the plain-language refusals of contracts/canvas-interactions.md §5.
 */
export type PreCheck = { ok: true } | { ok: false; kind: "already_connected"; connection: Connection; message: string } | { ok: false; kind: "refused"; message: string; link?: "agent-settings" | "start-machine" };

export interface PreCheckInput {
  readonly agent: Pick<AgentSummary, "id" | "name"> & { readonly toolKeys?: readonly string[] | undefined };
  readonly resource: { readonly id: string; readonly name: string; readonly type: string; readonly status: string };
  /** Name of the machine the resource belongs to, if any (for "Start {Machine} first"). */
  readonly machineName?: string | undefined;
  readonly existing: readonly Connection[];
  readonly tools: readonly Pick<ToolSummary, "key" | "resourceType" | "kind">[];
}

export function preCheckConnection(i: PreCheckInput): PreCheck {
  const dup = i.existing.find((c) => c.agentId === i.agent.id && c.members.some((m) => m.resourceId === i.resource.id));
  if (dup) return { ok: false, kind: "already_connected", connection: dup, message: `${i.agent.name} already uses ${i.resource.name}. Change it here.` };
  if (i.resource.status !== "available") {
    const start = i.machineName ? ` Start ${i.machineName} first.` : "";
    return { ok: false, kind: "refused", link: "start-machine", message: `${i.resource.name} is ${i.resource.status}.${start}` };
  }
  // Only enforceable when the agent's tool keys are known: an agent whose tools we cannot see is left to the server.
  if (i.agent.toolKeys) {
    const keys = new Set(i.agent.toolKeys);
    const needed = i.tools.filter((t) => t.kind === "resource" && t.resourceType === i.resource.type);
    if (needed.length > 0 && !needed.some((t) => keys.has(t.key))) {
      return { ok: false, kind: "refused", link: "agent-settings", message: `${i.agent.name} has no ${i.resource.type} tool. Add one in the agent's settings, then connect.` };
    }
  }
  return { ok: true };
}

/** Confirm stays disabled until at least one capability is chosen; this is the hint shown next to it. */
export function capabilityHint(agentName: string, selected: number): string | null {
  return selected === 0 ? `Choose at least one thing ${agentName} may do.` : null;
}

/** Server errors mapped to plain text; the panel stays open and nothing is drawn. */
export function explainServerError(e: unknown, ctx: { agent: string; resource: string }): string {
  if (e instanceof ApiError) {
    switch (e.code) {
      case "VERSION_CONFLICT":
        return `${ctx.resource} or ${ctx.agent} changed while you were editing. Reopen it and try again.`;
      case "RESOURCE_UNAVAILABLE":
        return `${ctx.resource} is not available right now. Start it first, then connect.`;
      case "NOT_FOUND":
        return `${ctx.resource} was removed. Nothing was changed.`;
      case "VALIDATION_FAILED":
        return e.issues.length > 0 ? e.issues.map((x) => x.message).join("; ") : "Some of the choices are not valid.";
      case "NETWORK_ERROR":
        return "Cannot reach the NEXUS server. Nothing was changed.";
      default:
        return e.message;
    }
  }
  return e instanceof Error ? e.message : "Something went wrong.";
}
