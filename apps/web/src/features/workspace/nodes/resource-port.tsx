import { Handle, Position } from "@xyflow/react";
import { memo } from "react";
import { DesktopIcon, BrowserIcon, FolderIcon, PlugIcon, TerminalIcon, type NexusIcon } from "../../../shared/ui/icons";
import { StatusMark } from "../../../shared/ui/status-mark";
import type { ResourcePort } from "../model/types";
import { ApprovalPin } from "./approval-pin";

const TYPE_ICON: Record<string, NexusIcon> = { desktop: DesktopIcon, browser: BrowserIcon, terminal: TerminalIcon, filesystem: FolderIcon };

/** A resource inside a machine block: a focusable connection target with its own status. */
function ResourcePortView({ port }: { port: ResourcePort }) {
  const Icon = TYPE_ICON[port.type] ?? PlugIcon;
  return (
    <li className="nx-port" data-testid="port-resource" data-id={port.resourceId} data-in-use={port.inUse ? "true" : undefined} tabIndex={0} aria-label={port.a11yLabel}>
      <Handle type="target" position={Position.Left} id={`res:${port.resourceId}`} aria-hidden="true" />
      <Icon size="sm" />
      <span className="nx-port-name">{port.name}</span>
      <StatusMark domain="resource" value={port.status} size="sm" />
      {port.inUse ? <span className="nx-port-use">in use</span> : null}
      {port.pin ? <ApprovalPin group={port.pin} target={{ kind: "resource", id: port.resourceId }} /> : null}
    </li>
  );
}
export const ResourcePortComponent = memo(ResourcePortView);
