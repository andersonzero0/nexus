import { EMPTY_SELECTION, SelectionSchema, parseSelection, type Selection } from "../model/arrangement-schema";

/** `sessionStorage["nexus.workspace.selection"]`: keys only (never server data), so the selection survives a trip to a page outside the canvas. */
export const SELECTION_KEY = "nexus.workspace.selection";

export function readSelection(exists: (key: string) => boolean = () => true): Selection {
  try {
    const raw = sessionStorage.getItem(SELECTION_KEY);
    if (raw === null) return EMPTY_SELECTION;
    return parseSelection(JSON.parse(raw), exists);
  } catch {
    return EMPTY_SELECTION;
  }
}

export function writeSelection(selected: readonly string[]): void {
  const value = SelectionSchema.safeParse({ version: 1, selected: selected.slice(0, 200) });
  if (!value.success) return;
  try {
    sessionStorage.setItem(SELECTION_KEY, JSON.stringify(value.data));
  } catch {
    /* session storage unavailable: the selection simply is not restored */
  }
}
