import { describe, expect, it } from "vitest";
import { normalizeSelector } from "../../src/modules/adapters/browser/browser.adapter.js";
import { gridError, gridToScreen, inImageFrame, keyboardAction, mouseAction, screenshotCaption, toScreenSpace } from "../../src/modules/adapters/desktop/desktop.adapter.js";
import { schemaHint } from "../../src/modules/gateway/gateway.service.js";

describe("desktop.mouse needs a position", () => {
  it.each(["move", "click", "double_click", "right_click", "scroll"])("%s without x/y is refused with a message that says how to get them", (action) => {
    const r = mouseAction({ action, resource: "Desktop" });
    expect(r).toHaveProperty("error");
    expect((r as { error: string }).error).toMatch(/needs x and y.*desktop\.screenshot/);
  });

  it("a half position is refused too (one coordinate is not a place)", () => {
    expect(mouseAction({ action: "click", x: 10 })).toHaveProperty("error");
  });

  it("a click with both coordinates maps to the env-agent action", () => {
    expect(mouseAction({ action: "click", x: 12, y: 34 })).toMatchObject({ action: { action: "click", x: 12, y: 34, button: "left", count: 1 } });
  });

  it("origin (0, 0) is a valid position when it is given", () => {
    expect(mouseAction({ action: "click", x: 0, y: 0 })).toMatchObject({ action: { action: "click", x: 0, y: 0 } });
  });
});

describe("normalizeSelector", () => {
  it("rewrites jQuery :contains() to Playwright :has-text()", () => {
    expect(normalizeSelector('a:contains("Learn more")')).toBe('a:has-text("Learn more")');
    expect(normalizeSelector("li:contains(a) b:contains(c)")).toBe("li:has-text(a) b:has-text(c)");
  });
  it("leaves every other selector alone", () => {
    expect(normalizeSelector('a[href*="iana"]')).toBe('a[href*="iana"]');
  });
});

describe("schemaHint", () => {
  it("names the accepted fields, the required ones and the exclusive alternatives", () => {
    const hint = schemaHint({ type: "object", properties: { resourceId: {}, resource: {}, keys: {}, text: {} }, oneOf: [{ required: ["keys"] }, { required: ["text"] }] });
    expect(hint).toBe("Accepted fields: resource, keys, text; give exactly one of: keys or text.");
    expect(schemaHint({ properties: { keys: {}, text: {} }, anyOf: [{ required: ["keys"] }, { required: ["text"] }] })).toBe("Accepted fields: keys, text; give exactly one of: keys or text.");
  });
  it("lists required fields and survives a schema without properties", () => {
    expect(schemaHint({ properties: { action: {}, x: {} }, required: ["action"] })).toBe("Accepted fields: action, x; required: action.");
    expect(schemaHint(undefined)).toBe("Accepted fields: .");
  });
});

describe("toScreenSpace", () => {
  it("turns positions seen on a half-size screenshot into real-screen positions", () => {
    expect(toScreenSpace({ action: "click", x: 320, y: 25 }, 0.5)).toEqual({ action: "click", x: 640, y: 50 });
    expect(toScreenSpace({ action: "drag", x: 10, y: 20, toX: 30, toY: 40 }, 0.5)).toEqual({ action: "drag", x: 20, y: 40, toX: 60, toY: 80 });
  });
  it("leaves scroll amount, a full-size frame and a missing position alone", () => {
    expect(toScreenSpace({ action: "scroll", x: 10, y: 10, scrollY: -3 }, 0.5)).toMatchObject({ scrollY: -3 });
    expect(toScreenSpace({ action: "click", x: 7, y: 9 }, 1)).toEqual({ action: "click", x: 7, y: 9 });
    expect(toScreenSpace({ action: "click" }, 0.5)).toEqual({ action: "click" });
  });
});

describe("keyboardAction", () => {
  it("types text, and says keys was ignored when the model sent both", () => {
    const r = keyboardAction({ text: "https://example.org", keys: ["h", "t", "t", "p"] });
    expect(r).toMatchObject({ action: { action: "type", text: "https://example.org" }, activity: { kind: "type" } });
    expect((r as { note: string }).note).toMatch(/keys was ignored/);
  });
  it("types text alone without a note, and masks it in the activity", () => {
    const r = keyboardAction({ text: "secret" });
    expect(r).toMatchObject({ note: "" });
    expect(JSON.stringify(r)).not.toMatch(/"textMasked":"secret/);
  });
  it("presses named keys when there is no text", () => {
    expect(keyboardAction({ keys: ["ctrl", "l"] })).toMatchObject({ action: { action: "key", keys: ["ctrl", "l"] }, note: "" });
  });
  it("refuses an empty call with a message that names both fields", () => {
    expect(keyboardAction({})).toHaveProperty("error");
    expect(keyboardAction({ text: "", keys: [] })).toHaveProperty("error");
  });
});

describe("keys that spell a word", () => {
  it("types four or more single characters as text instead of pressing them as keys", () => {
    const r = keyboardAction({ keys: ["h", "t", "t", "p", "s", "://", "e", "x"] });
    expect(r).toMatchObject({ action: { action: "type", text: "https://ex" } });
    expect((r as { note: string }).note).toMatch(/typed as text/);
  });
  it("keeps a chord of named keys, a short chord and a single Enter as key presses", () => {
    expect(keyboardAction({ keys: ["ctrl", "shift", "t"] })).toMatchObject({ action: { action: "key" } });
    expect(keyboardAction({ keys: ["ctrl", "l"] })).toMatchObject({ action: { action: "key" } });
    expect(keyboardAction({ keys: ["a", "b", "c"] })).toMatchObject({ action: { action: "key" } });
    expect(keyboardAction({ keys: ["Enter"] })).toMatchObject({ action: { action: "key", keys: ["Enter"] } });
  });
});

describe("screenshot frame", () => {
  it("tells the agent the size of the picture and the range of x and y", () => {
    expect(screenshotCaption(640, 360)).toMatch(/640x360 px.*x \(0-639.*y \(0-359/);
  });
  it("says an out-of-screen position in the frame of the screenshot, not of the real screen", () => {
    expect(inImageFrame("target (1560,480) is outside the 1280x720 screen", { x: 780, y: 240 }, 0.5)).toBe("The position (780,240) is outside the 640x360 screenshot. Use x from 0 to 639 and y from 0 to 359.");
  });
  it("leaves every other message, and a full-size frame, alone", () => {
    expect(inImageFrame("env-agent answered 500", { x: 1, y: 1 }, 0.5)).toBe("env-agent answered 500");
    expect(inImageFrame("target (9,9) is outside the 1280x720 screen", { x: 9, y: 9 }, 1)).toBe("target (9,9) is outside the 1280x720 screen");
  });
});

describe("0-1000 grid", () => {
  it("maps the grid to the real screen, edge to edge", () => {
    expect(gridToScreen({ action: "click", x: 0, y: 0 }, 1280, 720)).toMatchObject({ x: 0, y: 0 });
    expect(gridToScreen({ action: "click", x: 1000, y: 1000 }, 1280, 720)).toMatchObject({ x: 1279, y: 719 });
    expect(gridToScreen({ action: "click", x: 500, y: 500 }, 1280, 720)).toMatchObject({ x: 640, y: 360 });
  });
  it("refuses a position outside the grid instead of pulling it to the edge, and maps drag ends", () => {
    expect(gridError({ action: "click", x: 99999, y: 5 })).toMatch(/x must be between 0 and 1000/);
    expect(gridError({ action: "click", x: 10, y: -5 })).toMatch(/y must be between/);
    expect(gridError({ action: "drag", x: 1, y: 2, toX: 1001, toY: 3 })).toMatch(/toX must be/);
    expect(gridError({ action: "click", x: 0, y: 1000 })).toBeUndefined();
    expect(gridToScreen({ action: "drag", x: 100, y: 100, toX: 900, toY: 900 }, 1000, 1000)).toMatchObject({ x: 100, y: 100, toX: 899, toY: 899 });
  });
  it("the caption and the out-of-range message speak the grid", () => {
    expect(screenshotCaption(640, 360, "grid")).toMatch(/0-1000 grid.*center is 500,500/);
    expect(inImageFrame("target (1,1) is outside the 1280x720 screen", {}, 0.5, "grid")).toMatch(/0 to 1000/);
  });
});
