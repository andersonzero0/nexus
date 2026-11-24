import { describe, expect, it } from "vitest";
import { dropLastGroup, selectTools, type SelectableTool, type SelectionInput } from "../../src/prompt/index.js";

const tool = (key: string, group: string, kind: SelectableTool["kind"] = "resource", description = `Does ${key}`): SelectableTool => ({
  key, kind, group, description, inputSchema: { type: "object", properties: { x: { type: "string", description: "a parameter" } }, additionalProperties: false },
});
const desktop = ["desktop.screenshot", "desktop.mouse", "desktop.keyboard"].map((k) => tool(k, "type:desktop"));
const sheets = Array.from({ length: 15 }, (_, i) => tool(`mcp.sheets.tool_${String(i).padStart(2, "0")}`, "integration:sheets", "mcp"));
const mail = Array.from({ length: 15 }, (_, i) => tool(`mcp.mail.tool_${String(i).padStart(2, "0")}`, "integration:mail", "mcp"));
const memory = ["memory.save", "memory.update", "memory.remove", "memory.search"].map((k) => tool(k, "memory", "global"));
const utility = ["calculator.evaluate", "clock.now"].map((k) => tool(k, "utility", "global"));

const base = (over: Partial<SelectionInput> = {}): SelectionInput => ({
  tools: [...utility, ...desktop, ...memory, ...sheets, ...mail], persistent: true, pinned: [], request: "", limitCount: 12, limitTokens: 1500, windowTokens: null, selectionEnabled: true,
  groupTexts: [
    { group: "type:desktop", text: "Main PC desktop: a graphical computer screen" },
    { group: "integration:sheets", text: "Sheets: reads and writes spreadsheets, sheet_read" },
    { group: "integration:mail", text: "Mail: sends and reads email messages" },
    { group: "utility", text: "clock.now calculator.evaluate" },
  ],
  aidTokens: { toolsFind: 60, outputRead: 70 }, ...over,
});

describe("tool selection (R13)", () => {
  it("within the limits every usable tool goes out unshortened; the only aid is output.read, and only with a non-global tool", () => {
    const r = selectTools(base({ tools: [...utility, ...desktop], limitCount: 12, limitTokens: 5000 }));
    expect(r.active).toBe(false);
    expect(r.sent.map((s) => s.key)).toEqual([...utility, ...desktop].map((t) => t.key));
    expect(r.sent.every((s) => s.why === "all")).toBe(true);
    expect(r.leftOut).toEqual([]);
    expect(r.aids).toEqual(["output.read"]);
    expect(selectTools(base({ tools: utility })).aids).toEqual([]); // globals only: nothing to read back
  });

  it("selection off sends everything, however many", () => {
    const r = selectTools(base({ selectionEnabled: false }));
    expect(r.sent).toHaveLength(base().tools.length);
    expect(r.active).toBe(false);
    expect(r.aids).not.toContain("tools.find");
  });

  it("over the limit: platform pins first, then whole groups by relevance; integration groups that do not fit are left out; tools.find is offered", () => {
    const r = selectTools(base({ request: "take a screenshot of the screen" }));
    expect(r.active).toBe(true);
    const keys = r.sent.map((s) => s.key);
    expect(keys).toEqual(expect.arrayContaining(["memory.save", "memory.update", "memory.remove", "memory.search", "desktop.screenshot", "desktop.mouse", "desktop.keyboard"]));
    expect(keys.some((k) => k.startsWith("mcp."))).toBe(false);
    expect(r.sent.find((s) => s.key === "memory.save")?.why).toBe("platform_pin");
    expect(r.sent.find((s) => s.key === "desktop.mouse")?.why).toBe("group");
    expect(keys.length).toBeLessThanOrEqual(12);
    expect(r.leftOut.filter((l) => l.key.startsWith("mcp.")).every((l) => l.reason === "group_not_selected")).toBe(true);
    expect(r.leftOut.filter((l) => l.key.startsWith("mcp."))).toHaveLength(30);
    expect(r.aids).toEqual(["tools.find", "output.read"]);
  });

  it("the request decides which group wins; ties follow the card's order", () => {
    const fewer = base({ tools: [...desktop, ...sheets.slice(0, 5), ...mail.slice(0, 5)], limitCount: 5, limitTokens: 5000, persistent: false });
    expect(selectTools({ ...fewer, request: "read the spreadsheet sheet_read" }).sent.map((s) => s.group)).toEqual(Array(5).fill("integration:sheets"));
    expect(selectTools({ ...fewer, request: "send an email message" }).sent.map((s) => s.group)).toEqual(Array(5).fill("integration:mail"));
    // nothing relevant: the card's order (desktop first)
    expect(selectTools({ ...fewer, request: "zzz" }).sent[0]?.group).toBe("type:desktop");
  });

  it("a group that does not fit is skipped and the next one is tried", () => {
    const r = selectTools(base({ tools: [...desktop, ...sheets, ...utility], limitCount: 6, persistent: false, request: "spreadsheet sheet_read" }));
    // sheets (15) can never fit in 6, so the best group that fits is chosen instead
    expect(r.sent.map((s) => s.group).every((g) => g !== "integration:sheets")).toBe(true);
    expect(r.sent.length).toBeGreaterThan(0);
  });

  it("a built-in resource group that does not fit whole still sends its leading tools, in catalog order; the rest is over_budget", () => {
    const browser = ["browser.click", "browser.download", "browser.navigate", "browser.read_page", "browser.type"].map((k, i): SelectableTool => ({ ...tool(k, "type:browser"), order: [3, 4, 0, 1, 2][i] as number }));
    const fs = ["fs.list", "fs.read", "fs.write", "fs.delete"].map((k) => tool(k, "type:filesystem"));
    const r = selectTools(base({
      tools: [...browser, ...fs, ...desktop], persistent: false, limitCount: 9, limitTokens: 5000, request: "baixe um arquivo da internet",
      groupTexts: [{ group: "type:filesystem", text: "Files" }, { group: "type:desktop", text: "Desktop" }, { group: "type:browser", text: "Browser" }],
    }));
    const keys = r.sent.map((s) => s.key);
    expect(keys).toEqual(expect.arrayContaining(["browser.navigate", "browser.read_page"]));
    expect(keys).not.toContain("browser.click"); // later in catalog order than the leading tools that fit
    expect(keys.length).toBeLessThanOrEqual(9);
    expect(r.leftOut.filter((l) => l.key.startsWith("browser.")).every((l) => l.reason === "over_budget")).toBe(true);
    expect(r.sent.find((s) => s.key === "browser.navigate")?.why).toBe("group");
    expect(r.aids).toContain("tools.find");
  });

  it("the owner's pins are kept (even from a group left out); one that is not usable is reported as pin_not_permitted", () => {
    const r = selectTools(base({ pinned: ["mcp.mail.tool_03", "mcp.mail.gone"], request: "screenshot" }));
    expect(r.sent.find((s) => s.key === "mcp.mail.tool_03")?.why).toBe("pinned");
    expect(r.leftOut).toContainEqual({ key: "mcp.mail.gone", reason: "pin_not_permitted" });
    expect(r.leftOut.find((l) => l.key === "mcp.mail.tool_03")).toBeUndefined();
  });

  it("the size budget is min(limitTokens, 20% of the window)", () => {
    const tight = selectTools(base({ tools: [...utility, ...desktop], limitCount: 64, limitTokens: 20_000, windowTokens: 2000 }));
    expect(tight.active).toBe(true); // 20% of 2,000 = 400 tokens: not everything fits
    const roomy = selectTools(base({ tools: [...utility, ...desktop], limitCount: 64, limitTokens: 20_000, windowTokens: 200_000 }));
    expect(roomy.active).toBe(false);
  });

  it("aids count toward the size budget but not the count", () => {
    const r = selectTools(base({ tools: desktop, limitCount: 3, limitTokens: 20_000, persistent: false }));
    expect(r.sent).toHaveLength(3); // exactly at the count limit: not over, the aid does not tip it
    expect(r.active).toBe(false);
  });

  it("is deterministic", () => {
    const i = base({ request: "send mail" });
    expect(selectTools(i)).toEqual(selectTools({ ...i, tools: [...i.tools] }));
  });

  it("dropLastGroup removes the lowest-ranked whole group, never a protected tool", () => {
    const keys = ["memory.save", "desktop.mouse", "desktop.keyboard", "mcp.a.x", "mcp.a.y"];
    const group = (k: string): string => (k.startsWith("memory") ? "memory" : k.startsWith("desktop") ? "type:desktop" : "integration:a");
    expect(dropLastGroup(keys, group, new Set(["memory.save"]))).toEqual({ keys: ["memory.save", "desktop.mouse", "desktop.keyboard"], dropped: 2 });
    expect(dropLastGroup(["memory.save"], group, new Set(["memory.save"]))).toBeNull();
  });
});
