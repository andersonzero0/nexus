import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { memo } from "react";
import { AgentIcon } from "../../../shared/ui/icons";
import { StatusMark } from "../../../shared/ui/status-mark";
import type { AgentBlock } from "../model/types";
import { BlockCard, Fact } from "./block-parts";
import { ActivityLine } from "./activity-line";
import { ApprovalPin } from "./approval-pin";
import { BlockMenu } from "./block-menu";

export type AgentNodeData = { block: AgentBlock } & Record<string, unknown>;
export type AgentNode = Node<AgentNodeData, "agent">;

function AgentNodeView({ data, selected }: NodeProps<AgentNode>) {
  const b = data.block;
  return (
    <BlockCard testId="block-agent" id={b.id} kind="agent" selected={selected}>
      <BlockMenu block={b} />
      <header className="nx-block-head">
        <span className="nx-block-icon" aria-hidden="true">
          <AgentIcon size="lg" />
        </span>
        <h3 className="nx-block-title">{b.name}</h3>
      </header>
      <StatusMark domain="agent" value={b.status} size="sm" />
      <dl className="nx-block-facts">
        <Fact label="Model" value={b.model ?? "not chosen"} />
        <Fact label="Effort" value={b.effort ?? "default"} />
      </dl>
      {b.activity ? <ActivityLine activity={b.activity} /> : null}
      {b.pin ? <ApprovalPin group={b.pin} target={{ kind: "agent", id: b.id }} /> : null}
      <Handle type="source" position={Position.Right} id="agent" aria-hidden="true" />
    </BlockCard>
  );
}
export const AgentNodeComponent = memo(AgentNodeView);
