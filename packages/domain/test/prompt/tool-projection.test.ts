import { TOOL_CATALOG } from "@nexus/contracts";
import { describe, expect, it } from "vitest";
import { projectTool, shortenText, RESOURCE_PARAM_SCHEMA } from "../../src/prompt/index.js";

const tool = (key: string) => {
  const t = TOOL_CATALOG.find((x) => x.key === key);
  if (!t) throw new Error(`no tool ${key}`);
  return t;
};

describe("resource tool projection (R7)", () => {
  it("removes resourceId and adds the resource name parameter exactly as the contract says", () => {
    const p = projectTool(tool("browser.navigate"), { shorten: false });
    const props = p.inputSchema["properties"] as Record<string, unknown>;
    expect(props["resourceId"]).toBeUndefined();
    expect(props["resource"]).toEqual({ type: "string", minLength: 1, maxLength: 200, description: "Name of the resource as listed in 'Where you work'. Omit it when only one is available." });
    expect(props["url"]).toBeDefined();
    expect(p.inputSchema["required"]).toEqual(["url"]);
    expect(p.inputSchema["additionalProperties"]).toBe(false);
  });

  it("the stored schema accepts resource or resourceId, both optional, and nothing else", () => {
    for (const t of TOOL_CATALOG.filter((x) => x.kind === "resource")) {
      const schema = t.inputSchema as Record<string, unknown>;
      const props = schema["properties"] as Record<string, unknown>;
      expect(props["resourceId"], t.key).toBeDefined();
      expect(props["resource"], t.key).toEqual(RESOURCE_PARAM_SCHEMA);
      expect((schema["required"] ?? []) as string[], t.key).not.toContain("resourceId");
      expect((schema["required"] ?? []) as string[], t.key).not.toContain("resource");
      expect(schema["additionalProperties"], t.key).toBe(false);
    }
  });

  it("global and mcp tools are unchanged", () => {
    const g = tool("clock.now");
    expect(projectTool(g, { shorten: false })).toEqual({ key: g.key, description: g.description, inputSchema: g.inputSchema, kind: g.kind });
    const mcp = { key: "mcp.x.sheet_read", kind: "mcp" as const, description: "Reads a sheet", inputSchema: { type: "object", properties: { id: { type: "string" } } } };
    expect(projectTool(mcp, { shorten: false }).inputSchema).toEqual(mcp.inputSchema);
  });

  it("every resource tool projects to a schema without resourceId", () => {
    for (const t of TOOL_CATALOG.filter((x) => x.kind === "resource")) {
      expect(JSON.stringify(projectTool(t, { shorten: false }).inputSchema), t.key).not.toContain("resourceId");
    }
  });
});

describe("shortening (only when selection is active)", () => {
  it("cuts at the last space before the limit and adds an ellipsis", () => {
    const text = "word ".repeat(80).trim();
    const out = shortenText(text, 200);
    expect(out.length).toBeLessThanOrEqual(200);
    expect(out.endsWith("…")).toBe(true);
    expect(out.slice(0, -1).endsWith("word")).toBe(true);
    expect(shortenText("short", 200)).toBe("short");
  });

  it("tool description ≤ 200, every parameter description ≤ 80 recursively, other keywords unchanged", () => {
    const longDesc = "lorem ipsum dolor sit amet ".repeat(30);
    const t = {
      key: "mcp.x.big", kind: "mcp" as const, description: longDesc,
      inputSchema: { type: "object", required: ["a"], properties: { a: { type: "string", description: longDesc, minLength: 2 }, nested: { type: "object", properties: { b: { type: "number", description: longDesc } } } } },
    };
    const p = projectTool(t, { shorten: true });
    expect(p.description.length).toBeLessThanOrEqual(200);
    const a = (p.inputSchema["properties"] as Record<string, { description: string; minLength?: number; type: string }>)["a"];
    expect(a?.description.length).toBeLessThanOrEqual(80);
    expect(a).toMatchObject({ type: "string", minLength: 2 });
    const b = ((p.inputSchema["properties"] as Record<string, { properties: Record<string, { description: string }> }>)["nested"])?.properties["b"];
    expect(b?.description.length).toBeLessThanOrEqual(80);
    expect(p.inputSchema["required"]).toEqual(["a"]);
    // not shortened when selection is off
    expect(projectTool(t, { shorten: false }).description).toBe(longDesc);
  });
});
