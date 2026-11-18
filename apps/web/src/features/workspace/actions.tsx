import { createContext, useContext } from "react";
import type { Block } from "./model/types";

/** Actions the canvas blocks can ask for without knowing which dialogs exist (kept out of the node props so nodes stay memoized). */
export interface WorkspaceActions {
  requestDelete: (block: Block) => void;
}
const noop: WorkspaceActions = { requestDelete: () => undefined };
export const WorkspaceActionsContext = createContext<WorkspaceActions>(noop);
export const useWorkspaceActions = (): WorkspaceActions => useContext(WorkspaceActionsContext);
