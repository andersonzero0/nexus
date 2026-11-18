/**
 * The canvas keyboard map (contracts/canvas-interactions.md §3) with its layout-independent matching rules, so it behaves the same on a
 * US and an ABNT2 keyboard. Pure: `matchShortcut` decides, the hook in `use-canvas-keys.ts` acts.
 *
 *  - letters (`C O A N H`, `Shift+A`, `Shift+T`): `event.key`, case-insensitive; Ctrl, Alt/AltGr and Meta must NOT be held;
 *  - characters `+ - 0 ?`: the produced character (`event.key`), whatever key combination makes it; the numpad works too;
 *  - `Shift+1`: `event.code === "Digit1"` with Shift (the produced character differs between layouts);
 *  - `Ctrl/⌘+K` and `Ctrl/⌘+Shift+O`: `event.code` (`KeyK`, `KeyO`) with the platform modifier.
 *  Single-letter and character shortcuts are ignored while focus is in an input, textarea, select or contenteditable.
 */
export type ShortcutId =
  | "palette"
  | "outline"
  | "fit"
  | "tidy"
  | "zoom-in"
  | "zoom-out"
  | "zoom-reset"
  | "new-note"
  | "create-menu"
  | "toggle-annotations"
  | "help"
  | "connect"
  | "open"
  | "approval"
  | "close";

export interface KeyEventLike {
  readonly key: string;
  readonly code: string;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  /** `getModifierState("AltGraph")`: AltGr types characters on many layouts and must never trigger a shortcut. */
  readonly altGraph?: boolean;
}

export interface KeyContext {
  /** Focus is in an input, textarea, select or contenteditable element. */
  readonly inEditable: boolean;
}

export function isEditableTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable || el.getAttribute("contenteditable") === "true") return true;
  return ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
}

export function matchShortcut(e: KeyEventLike, ctx: KeyContext): ShortcutId | null {
  const platform = e.ctrlKey || e.metaKey;
  // layout-independent chords by physical key
  if (platform && !e.altKey && e.code === "KeyK" && !e.shiftKey) return "palette";
  if (platform && !e.altKey && e.code === "KeyO" && e.shiftKey) return "outline";
  if (e.key === "Escape") return "close";
  if (ctx.inEditable) return null;
  if (platform || e.altKey || e.altGraph) return null;

  if (e.shiftKey && e.code === "Digit1") return "fit";
  // produced characters; `?` needs Shift on US and ABNT2 alike but is matched by what it produces
  if (e.key === "?") return "help";
  if (e.key === "+") return "zoom-in";
  if (e.key === "-") return "zoom-out";
  if (e.key === "0") return "zoom-reset";

  if (e.key.length !== 1) return null;
  const letter = e.key.toLowerCase();
  if (e.shiftKey) {
    if (letter === "a") return "create-menu";
    if (letter === "t") return "tidy";
    return null;
  }
  switch (letter) {
    case "c": return "connect";
    case "o": return "open";
    case "a": return "approval";
    case "n": return "new-note";
    case "h": return "toggle-annotations";
    default: return null;
  }
}

export interface ShortcutHelp {
  readonly id: ShortcutId | "arrows" | "delete" | "enter" | "tab";
  readonly keys: string;
  readonly does: string;
  /** The pointer or menu way to do the same (every shortcut has one). */
  readonly equivalent: string;
}

/** What the `?` dialog lists. Every row names its pointer or menu equivalent. */
export const SHORTCUT_HELP: readonly ShortcutHelp[] = [
  { id: "tab", keys: "Tab / Shift+Tab", does: "Move between the toolbar, blocks, lines and the outline", equivalent: "Click" },
  { id: "arrows", keys: "Arrow keys (block focused)", does: "Move the block 10 px (Shift: 50 px)", equivalent: "Drag the block" },
  { id: "enter", keys: "Enter / Esc (block)", does: "Move focus into the block's controls, and back out", equivalent: "Click a control" },
  { id: "connect", keys: "C", does: "Connect an agent, machine or resource to something", equivalent: "Drag a line from an agent" },
  { id: "open", keys: "O", does: "Open the machine, agent or resource panel", equivalent: "Double-click a block, or its Open button" },
  { id: "approval", keys: "A", does: "Open the approval waiting on the focused block", equivalent: "Click the approval pin" },
  { id: "delete", keys: "Delete / Backspace", does: "On a line: open it to remove access. On a block: open its delete confirmation. Never removes anything by itself", equivalent: "Click the line; block menu → Delete" },
  { id: "palette", keys: "Ctrl/⌘ + K", does: "Search and jump to anything; create things", equivalent: "Toolbar → Search" },
  { id: "outline", keys: "Ctrl/⌘ + Shift + O", does: "Show or hide the workspace outline", equivalent: "Toolbar → Outline" },
  { id: "fit", keys: "Shift + 1", does: "Fit everything in view", equivalent: "Toolbar → Fit everything" },
  { id: "tidy", keys: "Shift + T", does: "Tidy up the layout", equivalent: "Toolbar → Tidy up" },
  { id: "zoom-in", keys: "+", does: "Zoom in", equivalent: "Zoom controls" },
  { id: "zoom-out", keys: "-", does: "Zoom out", equivalent: "Zoom controls" },
  { id: "zoom-reset", keys: "0", does: "Reset zoom", equivalent: "Zoom controls" },
  { id: "create-menu", keys: "Shift + A", does: "Open the create menu", equivalent: "Toolbar → New…" },
  { id: "new-note", keys: "N", does: "New sticky note at the middle of the view", equivalent: "Create menu → Note" },
  { id: "toggle-annotations", keys: "H", does: "Hide or show the notes and drawings", equivalent: "Toolbar → Notes" },
  { id: "help", keys: "?", does: "Show this help", equivalent: "Toolbar → Keyboard help" },
  { id: "close", keys: "Esc", does: "Close a panel or the palette; cancel a line you are drawing (nothing is created)", equivalent: "Close button" },
];
