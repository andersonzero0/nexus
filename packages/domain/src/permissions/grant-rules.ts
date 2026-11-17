import { getCapability, type ResourceType } from "@nexus/contracts";
import type { PermissionRestrictions } from "./authorize.js";
import { validateHostGlob } from "./url-restrictions.js";

export interface RuleIssue {
  readonly path: string;
  readonly message: string;
}

/** Which restriction keys mean something for which resource type; anything else would be silently inert, so it is rejected. */
const APPLICABLE: Readonly<Record<ResourceType, readonly (keyof PermissionRestrictions)[]>> = {
  desktop: [],
  browser: ["urlAllow", "urlDeny", "allowInternal"],
  terminal: ["commands"],
  filesystem: ["paths"],
  host_filesystem: ["paths"],
  host_terminal: ["commands"],
  mcp_server: [],
};

const safeRelative = (p: string): boolean => !(p.includes("\0") || p.includes("\\") || p.startsWith("/") || /^[a-zA-Z]:/.test(p) || p.split("/").includes(".."));

/**
 * Save-time validation of grant restrictions (FR-032/FR-033): a malformed deny rule must never be a silent no-op.
 * `resourceType` null = a tool (MCP) grant, which takes no restrictions. Returns every problem found.
 */
export function validateGrantRestrictions(resourceType: ResourceType | null, r: PermissionRestrictions): RuleIssue[] {
  const issues: RuleIssue[] = [];
  const applicable = resourceType === null ? [] : APPLICABLE[resourceType];
  for (const key of Object.keys(r) as Array<keyof PermissionRestrictions>) {
    if (r[key] !== undefined && !applicable.includes(key)) issues.push({ path: `restrictions.${key}`, message: `${key} does not apply to ${resourceType ?? "tool"} grants` });
  }
  for (const key of ["urlAllow", "urlDeny"] as const) {
    r[key]?.forEach((g, i) => {
      if (!validateHostGlob(g)) issues.push({ path: `restrictions.${key}[${String(i)}]`, message: `"${g}" is not a valid host pattern (use example.com, *.example.com or *)` });
    });
  }
  r.paths?.forEach((p, i) => {
    if (!safeRelative(p)) issues.push({ path: `restrictions.paths[${String(i)}]`, message: `"${p}" must be a relative sub-path without ".."` });
  });
  r.commands?.forEach((c, i) => {
    if (c.path.includes("\0")) issues.push({ path: `restrictions.commands[${String(i)}].path`, message: "invalid command path" });
    if (c.argsPattern !== undefined) {
      try {
        new RegExp(`^(?:${c.argsPattern})$`);
      } catch {
        issues.push({ path: `restrictions.commands[${String(i)}].argsPattern`, message: "not a valid regular expression" });
      }
    }
  });
  return issues;
}

/**
 * Capabilities a grant may carry: each must exist in the catalog, belong to the target's resource type and be exposed by
 * the resource itself (grant ⊆ resource capabilities, data-model). `resource` null = MCP tool grant (`mcp.invoke` only).
 */
export function validateGrantCapabilities(resource: { readonly type: ResourceType; readonly capabilities: readonly string[] } | null, capabilities: readonly string[]): RuleIssue[] {
  const issues: RuleIssue[] = [];
  capabilities.forEach((c, i) => {
    const def = getCapability(c);
    const path = `capabilities[${String(i)}]`;
    if (!def) return void issues.push({ path, message: `unknown capability ${c}` });
    if (resource === null) {
      if (c !== "mcp.invoke") issues.push({ path, message: `${c} cannot be granted on a tool` });
      return;
    }
    if (def.resourceType !== resource.type) issues.push({ path, message: `${c} does not apply to a ${resource.type}` });
    else if (!resource.capabilities.includes(c)) issues.push({ path, message: `this resource does not expose ${c}` });
  });
  if (new Set(capabilities).size !== capabilities.length) issues.push({ path: "capabilities", message: "duplicate capabilities" });
  return issues;
}
