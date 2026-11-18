import { describe, expect, it } from "vitest";
import { SHORTCUT_HELP, matchShortcut, type KeyEventLike, type ShortcutId } from "../../src/features/workspace/keymap";

const ev = (over: Partial<KeyEventLike> & { key: string }): KeyEventLike => ({ code: "", shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, ...over });
const free = { inEditable: false };
const editing = { inEditable: true };

describe("keymap: letters match by event.key, case-insensitively (T123)", () => {
  it.each([
    ["c", "connect"],
    ["C", "connect"],
    ["o", "open"],
    ["a", "approval"],
    ["n", "new-note"],
    ["h", "toggle-annotations"],
  ] as const)("%s ⇒ %s", (key, id) => {
    expect(matchShortcut(ev({ key, code: `Key${key.toUpperCase()}` }), free)).toBe(id);
  });
  it("Shift+A is the create menu and Shift+T is tidy up (the produced letter is upper case)", () => {
    expect(matchShortcut(ev({ key: "A", code: "KeyA", shiftKey: true }), free)).toBe("create-menu");
    expect(matchShortcut(ev({ key: "T", code: "KeyT", shiftKey: true }), free)).toBe("tidy");
  });
  it("matches the produced letter on a layout where the physical key is elsewhere (AZERTY: A is on KeyQ)", () => {
    expect(matchShortcut(ev({ key: "a", code: "KeyQ" }), free)).toBe("approval");
  });
});

describe("keymap: characters match what they produce, on US and ABNT2", () => {
  it("+, -, 0 and ? by event.key, whichever key makes them", () => {
    expect(matchShortcut(ev({ key: "+", code: "Equal", shiftKey: true }), free)).toBe("zoom-in"); // US
    expect(matchShortcut(ev({ key: "+", code: "NumpadAdd" }), free)).toBe("zoom-in"); // numpad
    expect(matchShortcut(ev({ key: "-", code: "Minus" }), free)).toBe("zoom-out");
    expect(matchShortcut(ev({ key: "-", code: "NumpadSubtract" }), free)).toBe("zoom-out");
    expect(matchShortcut(ev({ key: "0", code: "Digit0" }), free)).toBe("zoom-reset");
    expect(matchShortcut(ev({ key: "0", code: "Numpad0" }), free)).toBe("zoom-reset");
    expect(matchShortcut(ev({ key: "?", code: "Slash", shiftKey: true }), free)).toBe("help"); // US
    expect(matchShortcut(ev({ key: "?", code: "IntlRo", shiftKey: true }), free)).toBe("help"); // ABNT2: the extra key left of Right Shift
    expect(matchShortcut(ev({ key: "?", code: "KeyW", shiftKey: true }), free)).toBe("help"); // any layout that produces it
  });
  it("Shift+1 matches by event.code even though the produced character differs between layouts", () => {
    expect(matchShortcut(ev({ key: "!", code: "Digit1", shiftKey: true }), free)).toBe("fit"); // US and ABNT2
    expect(matchShortcut(ev({ key: "&", code: "Digit1", shiftKey: true }), free)).toBe("fit"); // AZERTY
    expect(matchShortcut(ev({ key: "1", code: "Digit1" }), free)).toBeNull(); // no Shift: not a shortcut
  });
});

describe("keymap: chords match by event.code with the platform modifier", () => {
  it("Ctrl/⌘+K and Ctrl/⌘+Shift+O", () => {
    expect(matchShortcut(ev({ key: "k", code: "KeyK", ctrlKey: true }), free)).toBe("palette");
    expect(matchShortcut(ev({ key: "k", code: "KeyK", metaKey: true }), free)).toBe("palette");
    expect(matchShortcut(ev({ key: "O", code: "KeyO", ctrlKey: true, shiftKey: true }), free)).toBe("outline");
    expect(matchShortcut(ev({ key: "o", code: "KeyO", metaKey: true, shiftKey: true }), free)).toBe("outline");
    expect(matchShortcut(ev({ key: "o", code: "KeyO", ctrlKey: true }), free)).toBeNull(); // Ctrl+O alone is the browser's
  });
  it("the palette chord works from an input too (it is not a single-letter shortcut)", () => {
    expect(matchShortcut(ev({ key: "k", code: "KeyK", ctrlKey: true }), editing)).toBe("palette");
  });
});

describe("keymap: shortcuts are ignored where typing happens or a modifier is held", () => {
  const letters: Array<Partial<KeyEventLike> & { key: string }> = [{ key: "c", code: "KeyC" }, { key: "n", code: "KeyN" }, { key: "+", code: "Equal", shiftKey: true }, { key: "?", code: "Slash", shiftKey: true }, { key: "!", code: "Digit1", shiftKey: true }, { key: "A", code: "KeyA", shiftKey: true }];
  it("in an input, textarea, select or contenteditable nothing fires except Esc and the chords", () => {
    for (const l of letters) expect(matchShortcut(ev(l), editing), l.key).toBeNull();
    expect(matchShortcut(ev({ key: "Escape", code: "Escape" }), editing)).toBe("close");
  });
  it("with Ctrl, Alt or Meta held a letter is not a shortcut (AltGr types characters on many layouts)", () => {
    expect(matchShortcut(ev({ key: "c", code: "KeyC", ctrlKey: true }), free)).toBeNull();
    expect(matchShortcut(ev({ key: "c", code: "KeyC", metaKey: true }), free)).toBeNull();
    expect(matchShortcut(ev({ key: "c", code: "KeyC", altKey: true }), free)).toBeNull();
    expect(matchShortcut(ev({ key: "?", code: "Slash", altGraph: true }), free)).toBeNull();
    expect(matchShortcut(ev({ key: "c", code: "KeyC", ctrlKey: true, altKey: true }), free)).toBeNull(); // AltGr on Windows is Ctrl+Alt
  });
  it("unrelated keys and other letters do nothing", () => {
    for (const key of ["x", "Enter", "Tab", "ArrowLeft", "Delete", "Backspace", "F1"]) expect(matchShortcut(ev({ key }), free), key).toBeNull();
  });
});

describe("help data", () => {
  it("every shortcut has a pointer or menu equivalent and a description", () => {
    for (const row of SHORTCUT_HELP) {
      expect(row.equivalent.length, row.id).toBeGreaterThan(0);
      expect(row.does.length, row.id).toBeGreaterThan(0);
    }
  });
  it("lists every shortcut the matcher can return", () => {
    const listed = new Set<string>(SHORTCUT_HELP.map((r) => r.id));
    const all: ShortcutId[] = ["palette", "outline", "fit", "tidy", "zoom-in", "zoom-out", "zoom-reset", "new-note", "create-menu", "toggle-annotations", "help", "connect", "open", "approval", "close"];
    for (const id of all) expect(listed.has(id), id).toBe(true);
  });
});
