import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { memo } from "react";
import { PlugIcon } from "../../../shared/ui/icons";
import { StatusMark } from "../../../shared/ui/status-mark";
import type { ResourceBlock } from "../model/types";
import { BlockCard, Fact } from "./block-parts";
import { ApprovalPin } from "./approval-pin";
import { BlockMenu } from "./block-menu";

export type ResourceNodeData = { block: ResourceBlock } & Record<string, unknown>;
export type ResourceNode = Node<ResourceNodeData, "resource">;

function ResourceNodeView({ data, selected }: NodeProps<ResourceNode>) {
  const b = data.block;
  return (
    <BlockCard testId="block-resource" id={b.id} kind="resource" selected={selected}>
      <BlockMenu block={b} />
      <Handle type="target" position={Position.Left} id={`res:${b.id}`} aria-hidden="true" />
      <header className="nx-block-head">
        <span className="nx-block-icon" aria-hidden="true">
          <PlugIcon size="lg" />
        </span>
        <h3 className="nx-block-title">{b.name}</h3>
      </header>
      <StatusMark domain="resource" value={b.status} size="sm" />
      {b.inUse ? <span className="nx-port-use" data-testid="resource-in-use">in use</span> : null}
      {b.pin ? <ApprovalPin group={b.pin} target={{ kind: "resource", id: b.id }} /> : null}
      <dl className="nx-block-facts">
        <Fact label="Type" value={b.type} />
        <Fact label="Origin" value={b.originKind} />
      </dl>
    </BlockCard>
  );
}
export const ResourceNodeComponent = memo(ResourceNodeView);
