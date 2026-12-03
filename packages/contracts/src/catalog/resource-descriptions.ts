import type { ResourceType } from "./capabilities.js";

/**
 * Generic, model-facing description of each resource type (spec 004, FR-023; contracts/prompt-layers.md §4). The label and the line are
 * contracts: tests compare them byte for byte. The card adds the closing period.
 */
export interface ResourceDescription {
  readonly label: string;
  readonly line: string;
}

export const RESOURCE_DESCRIPTIONS: Readonly<Record<ResourceType, ResourceDescription>> = {
  desktop: { label: "desktop", line: "a graphical computer screen: take a screenshot first to see it, then click and type at positions in that image to use applications" },
  browser: { label: "browser", line: "a web browser: open pages, read them, click, type and download" },
  terminal: { label: "terminal", line: "a command line on that machine: run commands" },
  filesystem: { label: "files", line: "the files of that machine: list, read, write or delete them as your permissions allow" },
  host_filesystem: { label: "host folder", line: "a folder on the owner's own computer: read or change its files as your permissions allow" },
  host_terminal: { label: "host terminal", line: "allowed commands on the owner's own computer" },
  mcp_server: { label: "integration", line: "an external service connected by the owner: use its tools" },
};

/** The description of a type, with a neutral fallback for a type the catalog does not know yet. */
export function describeResourceType(type: string): ResourceDescription {
  return (RESOURCE_DESCRIPTIONS as Readonly<Record<string, ResourceDescription | undefined>>)[type] ?? { label: type.replaceAll("_", " "), line: "a resource: use its tools" };
}
