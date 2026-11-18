import { isAllowedIntegrationUrl, type Integration, type IntegrationCreate, type IntegrationStatus } from "@nexus/contracts";

/** Pure form logic for MCP integrations (no React). The server validates everything again. */
export type IntegrationField = "name" | "url" | "authSecret";
export interface IntegrationForm {
  name: string;
  url: string;
  authSecret: string;
}
export const EMPTY_INTEGRATION: IntegrationForm = { name: "", url: "", authSecret: "" };

export function buildIntegrationBody(v: IntegrationForm): { body: IntegrationCreate } | { errors: Partial<Record<IntegrationField, string>> } {
  const errors: Partial<Record<IntegrationField, string>> = {};
  const name = v.name.trim();
  const url = v.url.trim();
  if (!name) errors.name = "Name is required.";
  else if (name.length > 80) errors.name = "Name must be at most 80 characters.";
  if (!url) errors.url = "Enter the address of the MCP server.";
  else if (!isAllowedIntegrationUrl(url)) errors.url = "Use an https:// address (http:// only for this computer), without a user name or password in it.";
  if (Object.keys(errors).length > 0) return { errors };
  return { body: { name, kind: "mcp_streamable_http", url, ...(v.authSecret.trim() ? { authSecret: v.authSecret.trim() } : {}) } };
}

export const STATUS_HELP: Record<IntegrationStatus, string> = {
  connected: "Reachable. Its tools are listed below.",
  disconnected: "Not reachable right now. Calls to its tools fail at once until it is back.",
  unauthorized: "The server rejected the access token. Register it again with a valid one.",
  error: "The server answered in a way NEXUS cannot use.",
};

export const toolsLabel = (i: Pick<Integration, "toolCount">): string => `${String(i.toolCount)} ${i.toolCount === 1 ? "tool" : "tools"}`;

/** Agents that could still be given a tool: not already holding it. */
export function agentsWithoutAccess<A extends { id: string }>(agents: readonly A[], granted: ReadonlyArray<{ id: string }>): A[] {
  const have = new Set(granted.map((g) => g.id));
  return agents.filter((a) => !have.has(a.id));
}
