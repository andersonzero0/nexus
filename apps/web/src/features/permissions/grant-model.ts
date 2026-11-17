import { CAPABILITY_CATALOG, type CapabilityDefinition, type GrantRestrictions, type ResourceType } from "@nexus/contracts";

/** Flip when the approvals flow ships (US4): until then a capability that asks for approval is refused at call time. */
export const approvalsAvailable = (): boolean => false;

export interface CapabilityRow {
  readonly key: string;
  readonly access: "read" | "write";
  readonly sensitivity: "low" | "medium" | "high";
  readonly asksApproval: boolean;
  readonly label: string;
}

const LABEL: Record<string, string> = {
  "desktop.view": "See the screen",
  "desktop.input": "Use mouse and keyboard",
  "browser.navigate": "Open web addresses",
  "browser.read": "Read pages",
  "browser.interact": "Click, type and select on pages",
  "browser.download": "Download files",
  "terminal.exec": "Run commands",
  "fs.read": "Read files",
  "fs.write": "Write files",
  "fs.delete": "Delete files",
  "host_fs.read": "Read files on this computer",
  "host_fs.write": "Write files on this computer",
  "host_fs.delete": "Delete files on this computer",
  "host_terminal.exec": "Run commands on this computer",
  "mcp.invoke": "Call this integration's tools",
};

/** Capabilities a grant on a resource can carry: what the resource exposes, read-only ones first so write access stands out. */
export function capabilityRows(type: ResourceType, exposed: readonly string[]): CapabilityRow[] {
  return (CAPABILITY_CATALOG as readonly CapabilityDefinition[])
    .filter((c) => c.resourceType === type && exposed.includes(c.key))
    .map((c) => ({ key: c.key, access: c.access, sensitivity: c.sensitivity, asksApproval: c.defaultRequiresApproval, label: LABEL[c.key] ?? c.key }))
    .sort((a, b) => (a.access === b.access ? 0 : a.access === "read" ? -1 : 1));
}

export type RestrictionField = "urlAllow" | "urlDeny" | "allowInternal" | "paths" | "commands";

/** Restriction inputs that mean something for a resource type (the server rejects the rest). */
export function restrictionFieldsFor(type: ResourceType): readonly RestrictionField[] {
  switch (type) {
    case "browser": return ["urlAllow", "urlDeny", "allowInternal"];
    case "filesystem":
    case "host_filesystem": return ["paths"];
    case "terminal":
    case "host_terminal": return ["commands"];
    default: return [];
  }
}

export interface RestrictionForm {
  urlAllow: string;
  urlDeny: string;
  allowInternal: boolean;
  paths: string;
  /** One command per line: `path` or `path :: argsPattern`. */
  commands: string;
}

export const emptyRestrictionForm = (): RestrictionForm => ({ urlAllow: "", urlDeny: "", allowInternal: false, paths: "", commands: "" });

const lines = (text: string): string[] => text.split(/[\n,]/).map((s) => s.trim()).filter((s) => s.length > 0);

/** Form text → `GrantRestrictions` (only the fields that apply and are filled; undefined = no restrictions at all). */
export function restrictionsFromForm(type: ResourceType, f: RestrictionForm): GrantRestrictions | undefined {
  const fields = restrictionFieldsFor(type);
  const out: { -readonly [K in keyof GrantRestrictions]: GrantRestrictions[K] } = {};
  if (fields.includes("urlAllow") && lines(f.urlAllow).length > 0) out.urlAllow = lines(f.urlAllow);
  if (fields.includes("urlDeny") && lines(f.urlDeny).length > 0) out.urlDeny = lines(f.urlDeny);
  if (fields.includes("allowInternal") && f.allowInternal) out.allowInternal = true;
  if (fields.includes("paths") && lines(f.paths).length > 0) out.paths = lines(f.paths);
  if (fields.includes("commands")) {
    const cmds = f.commands.split("\n").map((s) => s.trim()).filter((s) => s.length > 0).map((s) => {
      const [path = "", ...rest] = s.split("::");
      const argsPattern = rest.join("::").trim();
      return argsPattern ? { path: path.trim(), argsPattern } : { path: path.trim() };
    });
    if (cmds.length > 0) out.commands = cmds;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function restrictionsToForm(r: GrantRestrictions | null | undefined): RestrictionForm {
  return {
    urlAllow: (r?.urlAllow ?? []).join("\n"),
    urlDeny: (r?.urlDeny ?? []).join("\n"),
    allowInternal: r?.allowInternal === true,
    paths: (r?.paths ?? []).join("\n"),
    commands: (r?.commands ?? []).map((c) => (c.argsPattern ? `${c.path} :: ${c.argsPattern}` : c.path)).join("\n"),
  };
}

/** One-line description of restrictions for lists ("only *.example.com · never bad.example.com"). */
export function describeRestrictions(r: Readonly<Record<string, unknown>> | null | undefined): string | null {
  if (!r) return null;
  const g = r as GrantRestrictions;
  const parts: string[] = [];
  if (g.urlAllow?.length) parts.push(`only ${g.urlAllow.join(", ")}`);
  if (g.urlDeny?.length) parts.push(`never ${g.urlDeny.join(", ")}`);
  if (g.allowInternal) parts.push("internal addresses allowed");
  if (g.paths?.length) parts.push(`paths ${g.paths.join(", ")}`);
  if (g.commands?.length) parts.push(`commands ${g.commands.map((c) => c.path).join(", ")}`);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** Plain-language summary of a capability set: how much of it can change things. */
export function summarizeCapabilities(keys: readonly string[]): { read: number; write: number; sensitive: number } {
  const defs = (CAPABILITY_CATALOG as readonly CapabilityDefinition[]).filter((c) => keys.includes(c.key));
  return { read: defs.filter((c) => c.access === "read").length, write: defs.filter((c) => c.access === "write").length, sensitive: defs.filter((c) => c.sensitivity === "high").length };
}
