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
  /**
   * Spec 004: a platform aid (`tools.find`, `output.read`, `resources.list`) is never assignable and never listed by
   * `GET /tools`; the platform offers it per run. Absent = false.
   */
  readonly platformAid?: boolean;
}

/**
 * Spec 004 selection group of a tool: `type:<resourceType>` for a resource tool, `integration:<id>` for an MCP tool,
 * `memory` for the `memory.*` tools, `utility` for every other global tool.
 */
export function toolGroupOf(tool: { readonly key: string; readonly kind: ToolKind; readonly resourceType?: string | null; readonly integrationId?: string | null }): string {
  if (tool.kind === "resource" && tool.resourceType) return `type:${tool.resourceType}`;
  if (tool.kind === "mcp") return `integration:${tool.integrationId ?? tool.key.split(".")[0] ?? "unknown"}`;
  if (tool.key.startsWith("memory.")) return "memory";
  return "utility";
}

const obj = (properties: Record<string, unknown>, required: string[] = []): JsonSchema => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

const resourceId = { type: "string", format: "uuid", description: "Omit only when exactly one in-scope resource of the type is granted." };
/** Spec 004 (R7): the owner's name for the resource, as listed in "Where you work". The model sees this instead of `resourceId`. */
const resource = { type: "string", minLength: 1, maxLength: 200, description: "Name of the resource as listed in 'Where you work'. Omit it when only one is available." };
const selectorProps = {
  resourceId,
  resource,
  selector: { type: "string", minLength: 1, description: "CSS selector, e.g. a[href*=\"iana\"] or button:has-text(\"Submit\"). Not an accessibility role name such as textbox or link." },
  ref: { type: "string", minLength: 1, description: "Element ref printed as [ref=e12] by browser.read_page with mode accessibility. Pass e12 without brackets. Not the resource name." },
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
    key: "memory.save", kind: "global", description: "Saves a note to the agent's persistent memory. Say what kind of note it is: an owner preference, a lesson (what went wrong, then what to do instead) or a stable fact.", capability: null, resourceType: null,
    inputSchema: obj({ content: { type: "string", minLength: 1, maxLength: 4000 }, type: { enum: ["preference", "lesson", "fact"] } }, ["content", "type"]),
    producesVisual: false, safeToRetry: false, sensitiveParams: [], milestone: "M2", requiresPersistentMemory: true,
  },
  {
    key: "memory.update", kind: "global", description: "Changes the text or the type of one of your memory notes, named by its ref (like m12).", capability: null, resourceType: null,
    inputSchema: {
      type: "object",
      properties: { ref: { type: "string", pattern: "^m[1-9][0-9]{0,8}$" }, content: { type: "string", minLength: 1, maxLength: 4000 }, type: { enum: ["preference", "lesson", "fact"] } },
      required: ["ref"],
      anyOf: [{ required: ["content"] }, { required: ["type"] }],
      additionalProperties: false,
    },
    producesVisual: false, safeToRetry: false, sensitiveParams: [], milestone: "M2", requiresPersistentMemory: true,
  },
  {
    key: "memory.remove", kind: "global", description: "Removes one of your memory notes that turned out to be wrong, named by its ref (like m12).", capability: null, resourceType: null,
    inputSchema: obj({ ref: { type: "string", pattern: "^m[1-9][0-9]{0,8}$" } }, ["ref"]),
    producesVisual: false, safeToRetry: false, sensitiveParams: [], milestone: "M2", requiresPersistentMemory: true,
  },
  {
    key: "memory.search", kind: "global", description: "Searches the agent's persistent memory. Returns lines like [m12 lesson] text.", capability: null, resourceType: null,
    inputSchema: obj({ query: { type: "string", minLength: 1, maxLength: 1000 } }, ["query"]),
    producesVisual: false, safeToRetry: true, sensitiveParams: [], milestone: "M2", requiresPersistentMemory: true,
  },
  {
    key: "desktop.screenshot", kind: "resource", description: "Takes a screenshot of the desktop.", capability: "desktop.view", resourceType: "desktop",
    inputSchema: obj({ resourceId, resource, scale: { type: "number", minimum: 0.25, maximum: 1 } }),
    producesVisual: true, safeToRetry: true, sensitiveParams: [], milestone: "M1",
  },
  {
    key: "desktop.mouse", kind: "resource", description: "Moves, clicks, drags or scrolls the mouse. x and y are positions in your latest desktop.screenshot; the line under that screenshot says the scale to use.", capability: "desktop.input", resourceType: "desktop",
    inputSchema: {
      type: "object",
      properties: {
        resourceId,
        resource,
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
    key: "desktop.keyboard", kind: "resource", description: "Types text OR presses keys; send one per call. To type words or a URL use text (\"https://example.org\"). To press keys use keys with key names (\"ctrl\", \"l\", \"Return\", \"Tab\"), not letters of a sentence. Click the field first.", capability: "desktop.input", resourceType: "desktop",
    inputSchema: {
      type: "object",
      properties: {
        resourceId,
        resource,
        keys: { type: "array", items: { type: "string" }, minItems: 1, description: "Key names pressed together as a chord, e.g. [\"ctrl\", \"l\"] or [\"Return\"]. Not for typing words: use text." },
        text: { type: "string", maxLength: 10000, description: "Text to type into the focused field, e.g. a URL or a sentence. Do not send keys with it." },
      },
      // small models send both (letters in keys AND the sentence in text); the adapter types the text and says keys was ignored
      anyOf: [{ required: ["keys"] }, { required: ["text"] }],
      additionalProperties: false,
    },
    producesVisual: true, safeToRetry: false, sensitiveParams: ["/text"], milestone: "M1",
  },
  {
    key: "browser.navigate", kind: "resource", description: "Navigates the browser to an http(s) URL.", capability: "browser.navigate", resourceType: "browser",
    inputSchema: obj({ resourceId, resource, url: { type: "string", format: "uri", pattern: "^https?://" } }, ["url"]),
    producesVisual: true, safeToRetry: true, sensitiveParams: [], milestone: "M1",
  },
  {
    key: "browser.read_page", kind: "resource", description: "Reads the current page. mode text: plain text. mode accessibility: the element tree where each element ends with [ref=e12]; pass e12 as ref to browser.click, browser.type or browser.select.", capability: "browser.read", resourceType: "browser",
    inputSchema: obj({ resourceId, resource, mode: { enum: ["text", "accessibility"] }, maxChars: { type: "integer", minimum: 1, maximum: 32768 } }, ["mode"]),
    producesVisual: false, safeToRetry: true, sensitiveParams: [], milestone: "M1",
  },
  {
    key: "browser.screenshot", kind: "resource", description: "Takes a screenshot of the browser page.", capability: "browser.read", resourceType: "browser",
    inputSchema: obj({ resourceId, resource, fullPage: { type: "boolean" } }),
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
    inputSchema: obj({ resourceId, resource, keys: { type: "string", minLength: 1 } }, ["keys"]),
    producesVisual: true, safeToRetry: false, sensitiveParams: [], milestone: "M1",
  },
  {
    key: "browser.download", kind: "resource", description: "Downloads a file into the environment workspace.", capability: "browser.download", resourceType: "browser",
    inputSchema: obj({ resourceId, resource, url: { type: "string", format: "uri" }, ref: { type: "string" } }),
    producesVisual: false, safeToRetry: false, sensitiveParams: [], milestone: "M1",
  },
  {
    key: "terminal.exec", kind: "resource", description: "Runs a command in the environment terminal.", capability: "terminal.exec", resourceType: "terminal",
    inputSchema: obj({ resourceId, resource, command: { type: "string", minLength: 1 }, args: { type: "array", items: { type: "string" } }, cwd: { type: "string" } }, ["command"]),
    producesVisual: false, safeToRetry: false, sensitiveParams: [], milestone: "M2",
  },
  {
    key: "fs.list", kind: "resource", description: "Lists a directory in the environment filesystem.", capability: "fs.read", resourceType: "filesystem",
    inputSchema: obj({ resourceId, resource, path: { type: "string" } }, ["path"]),
    producesVisual: false, safeToRetry: true, sensitiveParams: [], milestone: "M2",
  },
  {
    key: "fs.read", kind: "resource", description: "Reads a file in the environment filesystem.", capability: "fs.read", resourceType: "filesystem",
    inputSchema: obj({ resourceId, resource, path: { type: "string" } }, ["path"]),
    producesVisual: false, safeToRetry: true, sensitiveParams: [], milestone: "M2",
  },
  {
    key: "fs.write", kind: "resource", description: "Writes a file in the environment filesystem.", capability: "fs.write", resourceType: "filesystem",
    inputSchema: obj({ resourceId, resource, path: { type: "string" }, content: { type: "string" } }, ["path", "content"]),
    producesVisual: false, safeToRetry: false, sensitiveParams: ["/content"], milestone: "M2",
  },
  {
    key: "fs.delete", kind: "resource", description: "Deletes a file in the environment filesystem.", capability: "fs.delete", resourceType: "filesystem",
    inputSchema: obj({ resourceId, resource, path: { type: "string" } }, ["path"]),
    producesVisual: false, safeToRetry: false, sensitiveParams: [], milestone: "M2",
  },
  {
    key: "host_fs.list", kind: "resource", description: "Lists a directory in an enabled host folder.", capability: "host_fs.read", resourceType: "host_filesystem",
    inputSchema: obj({ resourceId, resource, path: { type: "string" } }, ["path"]),
    producesVisual: false, safeToRetry: true, sensitiveParams: [], milestone: "M3",
  },
  {
    key: "host_fs.read", kind: "resource", description: "Reads a file in an enabled host folder.", capability: "host_fs.read", resourceType: "host_filesystem",
    inputSchema: obj({ resourceId, resource, path: { type: "string" } }, ["path"]),
    producesVisual: false, safeToRetry: true, sensitiveParams: [], milestone: "M3",
  },
  {
    key: "host_fs.write", kind: "resource", description: "Writes a file in an enabled host folder.", capability: "host_fs.write", resourceType: "host_filesystem",
    inputSchema: obj({ resourceId, resource, path: { type: "string" }, content: { type: "string" } }, ["path", "content"]),
    producesVisual: false, safeToRetry: false, sensitiveParams: ["/content"], milestone: "M3",
  },
  {
    key: "host_fs.delete", kind: "resource", description: "Deletes a file in an enabled host folder.", capability: "host_fs.delete", resourceType: "host_filesystem",
    inputSchema: obj({ resourceId, resource, path: { type: "string" } }, ["path"]),
    producesVisual: false, safeToRetry: false, sensitiveParams: [], milestone: "M3",
  },
  // Spec 004 platform aids: offered per run, never assignable, never listed by `GET /tools` (R13).
  {
    key: "tools.find", kind: "global", description: "Finds more of your tools by what you need them for. The tools it names can be used from your next step.", capability: null, resourceType: null,
    inputSchema: obj({ query: { type: "string", minLength: 1, maxLength: 200 } }, ["query"]),
    producesVisual: false, safeToRetry: true, sensitiveParams: [], milestone: "M1", platformAid: true,
  },
  {
    key: "output.read", kind: "global", description: "Reads more of a long tool output that was cut, by its ref (like o7k2m9q): a range of lines, or the lines that contain a word.", capability: null, resourceType: null,
    inputSchema: {
      type: "object",
      properties: {
        ref: { type: "string", pattern: "^o[0-9a-z]{6}$" },
        startLine: { type: "integer", minimum: 1 },
        lineCount: { type: "integer", minimum: 1, maximum: 400 },
        find: { type: "string", minLength: 1, maxLength: 200 },
      },
      required: ["ref"],
      allOf: [{ not: { required: ["find", "startLine"] } }, { not: { required: ["find", "lineCount"] } }],
      additionalProperties: false,
    },
    producesVisual: false, safeToRetry: true, sensitiveParams: [], milestone: "M1", platformAid: true,
  },
  {
    key: "resources.list", kind: "global", description: "Lists the machines and resources you can use, with what each is for. Use it to find the exact name to pass in \"resource\".", capability: null, resourceType: null,
    inputSchema: obj({ type: { type: "string", minLength: 1, maxLength: 40 }, query: { type: "string", minLength: 1, maxLength: 100 } }),
    producesVisual: false, safeToRetry: true, sensitiveParams: [], milestone: "M1", platformAid: true,
  },
  {
    key: "host_terminal.exec", kind: "resource", description: "Runs an allowlisted command on the host.", capability: "host_terminal.exec", resourceType: "host_terminal",
    inputSchema: obj({ resourceId, resource, command: { type: "string", minLength: 1 }, args: { type: "array", items: { type: "string" } }, cwd: { type: "string" } }, ["command", "args", "cwd"]),
    producesVisual: false, safeToRetry: false, sensitiveParams: [], milestone: "M3",
  },
] as const satisfies readonly ToolDefinition[];

export type BuiltinToolKey = (typeof TOOL_CATALOG)[number]["key"];

export const getBuiltinTool = (key: string): ToolDefinition | undefined =>
  (TOOL_CATALOG as readonly ToolDefinition[]).find((t) => t.key === key);
