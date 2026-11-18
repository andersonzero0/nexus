import { useEffect } from "react";
import { isEditableTarget, matchShortcut, type ShortcutId } from "./keymap";

export type CanvasKeyHandlers = Partial<Record<ShortcutId, () => void>>;

/** Focus is somewhere the canvas shortcuts belong: nothing in particular, the canvas, its toolbar or its outline — never a dialog, menu or side panel. */
function onCanvasSurface(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return true;
  if (target.closest("dialog, [role='dialog'], [role='menu'], [role='listbox'], aside")) return false;
  return target === document.body || target.closest("[data-testid='workspace-canvas'], [data-testid='canvas-toolbar'], [data-testid='workspace-outline'], [data-testid='status-strip']") !== null;
}

/**
 * Window-level canvas shortcuts. The chords (Ctrl/⌘+K, Ctrl/⌘+Shift+O) work anywhere; everything else only on the canvas surface and
 * never while typing. Shortcuts that need a focused block (C, O, A) are handled by the canvas itself.
 */
export function useCanvasKeys(handlers: CanvasKeyHandlers): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented) return;
      const inEditable = isEditableTarget(e.target);
      const id = matchShortcut({ key: e.key, code: e.code, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey, altGraph: e.getModifierState("AltGraph") }, { inEditable });
      if (!id || id === "close") return;
      const chord = id === "palette" || id === "outline";
      if (!chord && !onCanvasSurface(e.target)) return;
      const run = handlers[id];
      if (!run) return;
      e.preventDefault();
      run();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [handlers]);
}
