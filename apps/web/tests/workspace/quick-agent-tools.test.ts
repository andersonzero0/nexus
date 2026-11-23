import { LINUX_DESKTOP_MANIFEST, type EnvironmentTemplate, type ToolSummary } from "@nexus/contracts";
import { describe, expect, it } from "vitest";
import { defaultToolKeys } from "../../src/features/workspace/create/quick-agent";

const tool = (key: string, resourceType: string, access: "read" | "write"): ToolSummary =>
  ({ id: key, key, name: key, description: "", kind: "resource", resourceType, capability: { key, access, sensitivity: "low" }, enabled: true }) as unknown as ToolSummary;
const tools = [tool("browser.navigate", "browser", "read"), tool("browser.click", "browser", "write"), tool("fs.read", "filesystem", "read"), tool("host_fs.read", "host_filesystem", "read")];
const template = { id: "t", key: "linux-desktop", name: "Linux desktop", imageStatus: "ready", imageError: null, manifest: LINUX_DESKTOP_MANIFEST } as EnvironmentTemplate;

describe("quick agent default tools", () => {
  it("gives read-only tools for the resource kinds a template exposes", () => {
    expect(defaultToolKeys(tools, [], [template])).toEqual(["browser.navigate", "fs.read"]);
  });
  it("gives nothing while neither resources nor templates are known (this is why the form must wait for them)", () => {
    expect(defaultToolKeys(tools, [], [])).toEqual([]);
  });
});
