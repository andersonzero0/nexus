import { createContext, useContext } from "react";
import type { Block } from "./model/types";

/** Actions the canvas blocks can ask for without knowing which dialogs exist (kept out of the node props so nodes stay memoized). */
export interface WorkspaceActions {
  requestDelete: (block: Block) => void;
  /** Open the block's side panel (machine panel, agent card, resource panel). */
  openBlock: (block: Block) => void;
  /** "Add resource" from a machine block or its panel: a quick form bound to that machine. */
  addResource: (environmentId: string) => void;
  /** Open the approval card(s) waiting on an agent or a resource (the approval pin, or `A` on a block). */
  openApprovals: (target: { kind: "agent" | "resource"; id: string }) => void;
  /** The workspace is out of date: deciding and task controls are paused until it is up to date again. */
  stale: boolean;
}
const noop: WorkspaceActions = { requestDelete: () => undefined, openBlock: () => undefined, addResource: () => undefined, openApprovals: () => undefined, stale: false };
export const WorkspaceActionsContext = createContext<WorkspaceActions>(noop);
export const useWorkspaceActions = (): WorkspaceActions => useContext(WorkspaceActionsContext);
