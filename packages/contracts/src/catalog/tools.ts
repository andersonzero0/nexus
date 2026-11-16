import { z } from "zod";
import type { CapabilityKey, ResourceType } from "./capabilities.js";

export const TOOL_KINDS = ["global", "resource", "mcp"] as const;
export const ToolKindSchema = z.enum(TOOL_KINDS);
export type ToolKind = z.infer<typeof ToolKindSchema>;

export type JsonSchema = Readonly<Record<string, unknown>>;

export interface ToolDefinition {
  readonly key: string;
  readonly kind: Exclude<ToolKind, "mcp">;
  readonly description: string;
  /** Capability the tool maps to; null for global tools (they only need to be assigned to the agent). */
  readonly capability: CapabilityKey | null;
  readonly resourceType: ResourceType | null;
  /** JSON Schema of the tool input (validated by the gateway before authorization proceeds). */
  readonly inputSchema: JsonSchema;
  /** Produces an after-action visual capture (FR-047). */
  readonly producesVisual: boolean;
  readonly safeToRetry: boolean;
  /** JSON Pointers into the input holding sensitive values (masked in approvals/UI). */
  readonly sensitiveParams: readonly string[];
  readonly milestone: "M1" | "M2" | "M3";
  /** Offered only when the agent has `memory_mode = persistent`. */
  readonly requiresPersistentMemory?: boolean;
}

const obj = (properties: Record<string, unknown>, required: string[] = []): JsonSchema => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

const resourceId = { type: "string", format: "uuid", description: "Omit only when exactly one in-scope resource of the type is granted." };
const selectorProps = {
  resourceId,
  selector: { type: "string", minLength: 1 },
  ref: { type: "string", minLength: 1 },
};

/** Built-in tools: every row of contracts/resource-adapters.md "Tool catalog" except dynamic `mcp.*` tools. */
export const TOOL_CATALOG = [
  {
    key: "clock.now", kind: "global", description: "Returns the current date and time.", capability: null, resourceType: null,
    inputSchema: obj({ timezone: { type: "string", description: "IANA timezone, e.g. UTC or America/Sao_Paulo." } }),
    producesVisual: false, safeToRetry: true, sensitiveParams: [], milestone: "M1",
  },
  {
    key: "calculator.evaluate", kind: "global", description: "Evaluates an arithmetic expression safely.", capability: null, resourceType: null,
    inputSchema: obj({ expression: { type: "string", minLength: 1, maxLength: 1000 } }, ["expression"]),
    producesVisual: false, safeToRetry: true, sensitiveParams: [], milestone: "M1",
  },
  {
    key: "memory.save", kind: "global", description: "Saves a note to the agent's persistent memory.", capability: null, resourceType: null,
    inputSchema: obj({ content: { type: "string", minLength: 1, maxLength: 4000 } }, ["content"]),
    producesVisual: false, safeToRetry: false, sensitiveParams: [], milestone: "M2", requiresPersistentMemory: true,
  },
  {
    key: "memory.search", kind: "global", description: "Searches the agent's persistent memory.", capability: null, resourceType: null,
    inputSchema: obj({ query: { type: "string", minLength: 1, maxLength: 1000 } }, ["query"]),
    producesVisual: false, safeToRetry: true, sensitiveParams: [], milestone: "M2", requiresPersistentMemory: true,
  },
  {
    key: "desktop.screenshot", kind: "resource", description: "Takes a screenshot of the desktop.", capability: "desktop.view", resourceType: "desktop",
    inputSchema: obj({ resourceId, scale: { type: "number", minimum: 0.25, maximum: 1 } }),
    producesVisual: true, safeToRetry: true, sensitiveParams: [], milestone: "M1",
  },
  {
    key: "desktop.mouse", kind: "resource", description: "Moves, clicks, drags or scrolls the mouse.", capability: "desktop.input", resourceType: "desktop",
    inputSchema: {
      type: "object",
      properties: {
        resourceId,
        action: { enum: ["move", "click", "double_click", "right_click", "drag", "scroll"] },
        x: { type: "integer", minimum: 0 }, y: { type: "integer", minimum: 0 },
        toX: { type: "integer", minimum: 0 }, toY: { type: "integer", minimum: 0 },
        scrollY: { type: "integer" },
      },
      required: ["action"],
      additionalProperties: false,
    },
    producesVisual: true, safeToRetry: false, sensitiveParams: [], milestone: "M1",
  },
  {
    key: "desktop.keyboard", kind: "resource", description: "Presses keys or types text.", capability: "desktop.input", resourceType: "desktop",
    inputSchema: {
      type: "object",
      properties: {
        resourceId,
        keys: { type: "array", items: { type: "string" }, minItems: 1 },
        text: { type: "string", maxLength: 10000 },
      },
      oneOf: [{ required: ["keys"] }, { required: ["text"] }],
      additionalProperties: false,
    },
    producesVisual: true, safeToRetry: false, sensitiveParams: ["/text"], milestone: "M1",
  },
  {
    key: "browser.navigate", kind: "resource", description: "Navigates the browser to an http(s) URL.", capability: "browser.navigate", resourceType: "browser",
    inputSchema: obj({ resourceId, url: { type: "string", format: "uri", pattern: "^https?://" } }, ["url"]),
    producesVisual: true, safeToRetry: true, sensitiveParams: [], milestone: "M1",
  },
  {
    key: "browser.read_page", kind: "resource", description: "Reads the current page as text or accessibility tree.", capability: "browser.read", resourceType: "browser",
    inputSchema: obj({ resourceId, mode: { enum: ["text", "accessibility"] }, maxChars: { type: "integer", minimum: 1, maximum: 32768 } }, ["mode"]),
    producesVisual: false, safeToRetry: true, sensitiveParams: [], milestone: "M1",
  },
  {
    key: "browser.screenshot", kind: "resource", description: "Takes a screenshot of the browser page.", capability: "browser.read", resourceType: "browser",
    inputSchema: obj({ resourceId, fullPage: { type: "boolean" } }),
    producesVisual: true, safeToRetry: true, sensitiveParams: [], milestone: "M1",
  },
  {
    key: "browser.click", kind: "resource", description: "Clicks an element or coordinates.", capability: "browser.interact", resourceType: "browser",
    inputSchema: obj({ ...selectorProps, x: { type: "integer", minimum: 0 }, y: { type: "integer", minimum: 0 } }),
    producesVisual: true, safeToRetry: false, sensitiveParams: [], milestone: "M1",
  },
  {
    key: "browser.type", kind: "resource", description: "Types text into an element.", capability: "browser.interact", resourceType: "browser",
    inputSchema: obj({ ...selectorProps, text: { type: "string", maxLength: 10000 }, submit: { type: "boolean" } }, ["text"]),
    producesVisual: true, safeToRetry: false, sensitiveParams: ["/text"], milestone: "M1",
  },
  {
    key: "browser.select", kind: "resource", description: "Selects an option in a dropdown.", capability: "browser.interact", resourceType: "browser",
    inputSchema: obj({ ...selectorProps, value: { type: "string" } }, ["value"]),
    producesVisual: true, safeToRetry: false, sensitiveParams: [], milestone: "M1",
  },
  {
    key: "browser.press", kind: "resource", description: "Presses a key or key combination.", capability: "browser.interact", resourceType: "browser",
    inputSchema: obj({ resourceId, keys: { type: "string", minLength: 1 } }, ["keys"]),
    producesVisual: true, safeToRetry: false, sensitiveParams: [], milestone: "M1",
  },
  {
    key: "browser.download", kind: "resource", description: "Downloads a file into the environment workspace.", capability: "browser.download", resourceType: "browser",
    inputSchema: obj({ resourceId, url: { type: "string", format: "uri" }, ref: { type: "string" } }),
    producesVisual: false, safeToRetry: false, sensitiveParams: [], milestone: "M1",
  },
  {
    key: "terminal.exec", kind: "resource", description: "Runs a command in the environment terminal.", capability: "terminal.exec", resourceType: "terminal",
    inputSchema: obj({ resourceId, command: { type: "string", minLength: 1 }, args: { type: "array", items: { type: "string" } }, cwd: { type: "string" } }, ["command"]),
    producesVisual: false, safeToRetry: false, sensitiveParams: [], milestone: "M2",
  },
  {
    key: "fs.list", kind: "resource", description: "Lists a directory in the environment filesystem.", capability: "fs.read", resourceType: "filesystem",
    inputSchema: obj({ resourceId, path: { type: "string" } }, ["path"]),
    producesVisual: false, safeToRetry: true, sensitiveParams: [], milestone: "M2",
  },
  {
    key: "fs.read", kind: "resource", description: "Reads a file in the environment filesystem.", capability: "fs.read", resourceType: "filesystem",
    inputSchema: obj({ resourceId, path: { type: "string" } }, ["path"]),
    producesVisual: false, safeToRetry: true, sensitiveParams: [], milestone: "M2",
  },
  {
    key: "fs.write", kind: "resource", description: "Writes a file in the environment filesystem.", capability: "fs.write", resourceType: "filesystem",
    inputSchema: obj({ resourceId, path: { type: "string" }, content: { type: "string" } }, ["path", "content"]),
    producesVisual: false, safeToRetry: false, sensitiveParams: ["/content"], milestone: "M2",
  },
  {
    key: "fs.delete", kind: "resource", description: "Deletes a file in the environment filesystem.", capability: "fs.delete", resourceType: "filesystem",
    inputSchema: obj({ resourceId, path: { type: "string" } }, ["path"]),
    producesVisual: false, safeToRetry: false, sensitiveParams: [], milestone: "M2",
  },
  {
    key: "host_fs.list", kind: "resource", description: "Lists a directory in an enabled host folder.", capability: "host_fs.read", resourceType: "host_filesystem",
    inputSchema: obj({ resourceId, path: { type: "string" } }, ["path"]),
    producesVisual: false, safeToRetry: true, sensitiveParams: [], milestone: "M3",
  },
  {
    key: "host_fs.read", kind: "resource", description: "Reads a file in an enabled host folder.", capability: "host_fs.read", resourceType: "host_filesystem",
    inputSchema: obj({ resourceId, path: { type: "string" } }, ["path"]),
    producesVisual: false, safeToRetry: true, sensitiveParams: [], milestone: "M3",
  },
  {
    key: "host_fs.write", kind: "resource", description: "Writes a file in an enabled host folder.", capability: "host_fs.write", resourceType: "host_filesystem",
    inputSchema: obj({ resourceId, path: { type: "string" }, content: { type: "string" } }, ["path", "content"]),
    producesVisual: false, safeToRetry: false, sensitiveParams: ["/content"], milestone: "M3",
  },
  {
    key: "host_fs.delete", kind: "resource", description: "Deletes a file in an enabled host folder.", capability: "host_fs.delete", resourceType: "host_filesystem",
    inputSchema: obj({ resourceId, path: { type: "string" } }, ["path"]),
    producesVisual: false, safeToRetry: false, sensitiveParams: [], milestone: "M3",
  },
  {
    key: "host_terminal.exec", kind: "resource", description: "Runs an allowlisted command on the host.", capability: "host_terminal.exec", resourceType: "host_terminal",
    inputSchema: obj({ resourceId, command: { type: "string", minLength: 1 }, args: { type: "array", items: { type: "string" } }, cwd: { type: "string" } }, ["resourceId", "command", "args", "cwd"]),
    producesVisual: false, safeToRetry: false, sensitiveParams: [], milestone: "M3",
  },
] as const satisfies readonly ToolDefinition[];

export type BuiltinToolKey = (typeof TOOL_CATALOG)[number]["key"];

export const getBuiltinTool = (key: string): ToolDefinition | undefined =>
  (TOOL_CATALOG as readonly ToolDefinition[]).find((t) => t.key === key);
