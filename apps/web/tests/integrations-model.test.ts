import { describe, expect, it } from "vitest";
import { agentsWithoutAccess, buildIntegrationBody, toolsLabel } from "../src/features/integrations/model";

const errs = (r: ReturnType<typeof buildIntegrationBody>): Record<string, string | undefined> => ("errors" in r ? r.errors : {});

describe("integration form model", () => {
  it("builds a request; the token is optional and trimmed", () => {
    expect(buildIntegrationBody({ name: " Tracker ", url: " https://example.com/mcp ", authSecret: "" })).toEqual({ body: { name: "Tracker", kind: "mcp_streamable_http", url: "https://example.com/mcp" } });
    expect(buildIntegrationBody({ name: "Local", url: "http://127.0.0.1:7790/mcp", authSecret: " tok " })).toEqual({ body: { name: "Local", kind: "mcp_streamable_http", url: "http://127.0.0.1:7790/mcp", authSecret: "tok" } });
  });

  it("refuses plain http to other machines, credentials in the address, and empty fields", () => {
    expect(errs(buildIntegrationBody({ name: "", url: "", authSecret: "" }))).toEqual({ name: "Name is required.", url: "Enter the address of the MCP server." });
    expect(errs(buildIntegrationBody({ name: "x", url: "http://example.com/mcp", authSecret: "" }))["url"]).toContain("https://");
    expect(errs(buildIntegrationBody({ name: "x", url: "https://u:p@example.com/mcp", authSecret: "" }))["url"]).toBeDefined();
    expect(errs(buildIntegrationBody({ name: "x".repeat(81), url: "https://a.b", authSecret: "" }))["name"]).toContain("80");
  });

  it("words the tool count and lists the agents that can still be given a tool", () => {
    expect(toolsLabel({ toolCount: 1 })).toBe("1 tool");
    expect(toolsLabel({ toolCount: 8 })).toBe("8 tools");
    expect(agentsWithoutAccess([{ id: "a" }, { id: "b" }], [{ id: "a" }])).toEqual([{ id: "b" }]);
  });
});
