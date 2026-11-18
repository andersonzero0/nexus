import { createContext, useContext } from "react";
import type { Annotation } from "../../model/arrangement-schema";

/** What annotation nodes can ask the canvas for (kept out of node props so the nodes stay memoized). */
export interface AnnotationActions {
  update: (id: string, patch: Partial<Annotation>) => void;
  remove: (id: string) => void;
  /** The annotation whose text is being edited right now (a new note starts in editing). */
  editingId: string | null;
  setEditing: (id: string | null) => void;
}
const noop: AnnotationActions = { update: () => undefined, remove: () => undefined, editingId: null, setEditing: () => undefined };
export const AnnotationActionsContext = createContext<AnnotationActions>(noop);
export const useAnnotationActions = (): AnnotationActions => useContext(AnnotationActionsContext);
