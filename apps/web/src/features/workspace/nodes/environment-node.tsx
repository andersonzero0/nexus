import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { memo } from "react";
import { MachineIcon, PlusIcon } from "../../../shared/ui/icons";
import { useWorkspaceActions } from "../actions";
import { StatusMark } from "../../../shared/ui/status-mark";
import type { EnvironmentBlock } from "../model/types";
import { BlockCard, Fact } from "./block-parts";
import { BlockMenu } from "./block-menu";
import { ControlBanner } from "./control-banner";
import { MachineControls } from "./machine-controls";
import { MachineThumbnail } from "./machine-thumbnail";
import { ResourcePortComponent } from "./resource-port";

export type EnvironmentNodeData = { block: EnvironmentBlock } & Record<string, unknown>;
export type EnvironmentNode = Node<EnvironmentNodeData, "environment">;

const memory = (mb: number): string => (mb >= 1024 ? `${String(Math.round((mb / 1024) * 10) / 10)} GB` : `${String(mb)} MB`);

/** What the machine block tells: failure reason, system, size, live use (never 0 when unknown) and who is using it (FR-020, FR-042). */
export function EnvironmentFacts({ block: b }: { block: EnvironmentBlock }) {
  const unavailable = b.cpuPercent === null || b.memoryUsedMb === null;
  const users = [...new Set(b.usedBy)];
  return (
    <>
      {b.status === "failed" && b.statusReason ? <p className="nx-block-reason" data-testid="machine-failure">{b.statusReason}</p> : null}
      <dl className="nx-block-facts">
        <Fact label="System" value={b.os} />
        <Fact label="CPU" value={`${String(b.cpuCores)} ${b.cpuCores === 1 ? "core" : "cores"}`} />
        <Fact label="Memory" value={memory(b.memoryMb)} />
        <Fact label="In use" value={unavailable ? "unavailable" : `${String(b.cpuPercent)} % CPU · ${memory(b.memoryUsedMb)}`} />
      </dl>
      {users.length > 0 ? (
        <p className="nx-block-note" data-testid="machine-used-by">
          Used by {users.join(", ")}
        </p>
      ) : null}
    </>
  );
}

function EnvironmentNodeView({ data, selected }: NodeProps<EnvironmentNode>) {
  const b = data.block;
  const { addResource } = useWorkspaceActions();
  return (
    <BlockCard testId="block-environment" id={b.id} kind="environment" selected={selected}>
      <BlockMenu block={b} />
      <Handle type="target" position={Position.Left} id="machine" aria-hidden="true" />
      <header className="nx-block-head">
        <span className="nx-block-icon" aria-hidden="true">
          <MachineIcon size="lg" />
        </span>
        <h3 className="nx-block-title">{b.name}</h3>
      </header>
      <StatusMark domain="environment" value={b.status} reason={b.statusReason} size="sm" />
      <EnvironmentFacts block={b} />
      {b.status === "running" ? <ControlBanner block={b} /> : null}
      {b.status === "running" ? <MachineThumbnail environmentId={b.id} name={b.name} /> : null}
      {b.ports.length > 0 ? (
        <ul className="nx-ports" aria-label={`Resources of ${b.name}`}>
          {b.ports.map((p) => (
            <ResourcePortComponent key={p.resourceId} port={p} />
          ))}
        </ul>
      ) : (
        <p className="nx-block-note">No resources yet</p>
      )}
      {b.status === "running" ? (
        <button
          type="button"
          className="nodrag nopan nx-block-add"
          aria-label={`Add resource to ${b.name}`}
          onClick={() => {
            addResource(b.id);
          }}
        >
          <PlusIcon size="sm" /> Add resource
        </button>
      ) : null}
      <MachineControls block={b} />
    </BlockCard>
  );
}
export const EnvironmentNodeComponent = memo(EnvironmentNodeView);
