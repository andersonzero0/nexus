import { getCapability, type ResourceType } from "@nexus/contracts";
import { resolveApprovalRequirement, type ApprovalPolicy } from "../approvals/policy-resolution.js";
import { isInsideRoot } from "../paths/confine.js";
import { checkUrlRestrictions } from "./url-restrictions.js";

/**
 * `authorize()` — the single permission decision (FR-035..FR-038, Principle III). Pure: the caller (the Tool Gateway)
 * reads CURRENT grants, policies, resource and lease state for every operation and passes them in; nothing here is
 * cached, nothing is mutated, and the default is deny. Agent runtime and web MUST NOT import this module (depcruise).
 *
 * Decision order (first match wins): tool gate → resource resolution/scope → grant → capability → restrictions →
 * hold (user control / resource unavailable) → approval requirement → allow. A denial is never turned into a hold:
 * a call that is not permitted must not wait for the resource to come back.
 */

export type ResourceState = "available" | "unavailable" | "disconnected" | "unauthorized";

export interface PermissionRestrictions {
  readonly urlAllow?: readonly string[] | undefined;
  readonly urlDeny?: readonly string[] | undefined;
  readonly allowInternal?: boolean | undefined;
  /** Allowed relative sub-paths. Absent = no narrowing; an empty list allows nothing. */
  readonly paths?: readonly string[] | undefined;
  /** Allowed commands. Absent = no narrowing; an empty list allows nothing. */
  readonly commands?: ReadonlyArray<{ readonly path: string; readonly argsPattern?: string | undefined }> | undefined;
}

export interface AuthorizeTool {
  /** The tool's row id: lets an integration tool have an approval policy of its own. */
  readonly id?: string | undefined;
  readonly key: string;
  readonly kind: "global" | "resource" | "mcp";
  readonly enabled: boolean;
  readonly capabilityKey: string | null;
  readonly resourceType: ResourceType | null;
}

/** What a host terminal resource itself allows (its enabled scope). A grant can only narrow it, never widen it. */
export interface ResourceScope {
  readonly commands?: ReadonlyArray<{ readonly path: string; readonly argsPattern?: string | undefined }> | undefined;
  /** Absolute directories; a working directory must be one of them or below one. */
  readonly cwds?: readonly string[] | undefined;
}

export interface AuthorizeResource {
  readonly id: string;
  readonly type: ResourceType;
  readonly status: ResourceState;
  /** Capabilities the resource itself exposes; a grant can only narrow these. */
  readonly capabilities: readonly string[];
  /** The scope the user enabled the resource with (host terminal). Checked in addition to the grant's restrictions. */
  readonly scope?: ResourceScope | undefined;
}

export interface AuthorizeGrant {
  readonly id: string;
  readonly capabilities: readonly string[];
  readonly restrictions: PermissionRestrictions;
  readonly revoked: boolean;
}

export interface AuthorizeInput {
  readonly tool: AuthorizeTool;
  /** The tool is assigned to the agent. */
  readonly assigned: boolean;
  /** Target resource (resource-bound tools; for MCP tools, the integration's resource when known). */
  readonly resource: AuthorizeResource | null;
  readonly resourceInScope: boolean;
  /** The agent's most relevant grant for the target (active one preferred; a revoked one only to explain a denial). */
  readonly grant: AuthorizeGrant | null;
  /** The user currently controls the resource (take-control lease). */
  readonly userControl: boolean;
  readonly policies: readonly ApprovalPolicy[];
  /** The (validated) tool input; read for url/path/command restrictions only. */
  readonly input: Readonly<Record<string, unknown>>;
}

export type DenyCode =
  | "NOT_AUTHORIZED"
  | "GRANT_REVOKED"
  | "RESOURCE_NOT_IN_SCOPE"
  | "CAPABILITY_UNKNOWN"
  | "RESTRICTION_VIOLATION"
  | "HOST_COMMAND_NOT_ALLOWED"
  | "HOST_CWD_NOT_ALLOWED";

export type AuthorizeDecision =
  | { readonly kind: "allow"; readonly grantId?: string }
  | { readonly kind: "deny"; readonly code: DenyCode; readonly reason: string }
  | { readonly kind: "hold"; readonly reason: "user_control" | "resource_unavailable" }
  | { readonly kind: "require_approval"; readonly policyId: string | null; readonly capabilityKey: string; readonly expiryS: number | null; readonly grantId?: string };

const deny = (code: DenyCode, reason: string): AuthorizeDecision => ({ kind: "deny", code, reason });
const MCP_CAPABILITY = "mcp.invoke";

// ---- restriction helpers -------------------------------------------------------------------------------------

/** Segments of a relative, traversal-free path; undefined for anything that could escape or is ambiguous. */
function relativeSegments(raw: string): string[] | undefined {
  if (raw.includes("\0") || raw.includes("\\") || raw.startsWith("/") || /^[a-zA-Z]:/.test(raw)) return undefined;
  const segments = raw.split("/").filter((s) => s !== "" && s !== ".");
  if (segments.some((s) => s === "..")) return undefined;
  return segments;
}

/** True when `path` is a traversal-free relative path under one of the allowed sub-paths (adapters re-check this too). */
export function pathAllowed(path: unknown, allowed: readonly string[]): boolean {
  if (typeof path !== "string" || path === "") return false;
  const target = relativeSegments(path);
  if (!target) return false;
  return allowed.some((a) => {
    const prefix = relativeSegments(a);
    return prefix !== undefined && prefix.length <= target.length && prefix.every((s, i) => s === target[i]);
  });
}

const ARGS_LIMIT = 4096;

/**
 * Programs that read configuration or scripts FROM the project directory they run in (`.git/config` and `.gitattributes`,
 * `.npmrc` and lifecycle scripts, ...). They need an argument pattern to be enabled at all.
 */
export const PROJECT_CONFIG_PROGRAMS: ReadonlySet<string> = new Set(["git", "npm", "npx", "pnpm", "yarn", "pip", "pip3", "cargo", "go", "gradle", "mvn", "dotnet"]);

/**
 * The only programs that may run where an agent can write: they just read or print their operands. Everything else is
 * assumed able to run project-defined code (a script, a config, a plugin the agent could have written), because a list of
 * "dangerous" programs can never be complete.
 */
export const OPERANDS_ONLY_SAFE_PROGRAMS: ReadonlySet<string> = new Set(["ls", "cat", "echo", "pwd", "head", "tail", "wc", "date", "whoami", "id", "uname", "hostname", "sleep", "stat", "du", "df", "file", "basename", "dirname", "realpath", "sort", "uniq", "true", "false", "printf"]);

/** The first writable root that contains `cwd` or lies inside it (git walks up for `.git` and applies attributes to files below), if any. */
export function writableOverlap(cwd: string, writableRoots: readonly string[]): string | undefined {
  return writableRoots.find((r) => isInsideRoot(r, cwd) || isInsideRoot(cwd, r));
}

/**
 * Host-terminal variant of {@link commandAllowed}: an entry WITHOUT an argument pattern accepts plain operands only. An option
 * (`-c`, `-exec`, `--config=…`) is how most programs are told to run other code, so the user must opt in to options by
 * writing a pattern that allows them.
 */
export function hostCommandAllowed(input: Readonly<Record<string, unknown>>, allowed: NonNullable<PermissionRestrictions["commands"]>): boolean {
  if (!commandAllowed(input, allowed)) return false;
  const args = Array.isArray(input["args"]) ? (input["args"] as string[]) : [];
  const command = input["command"];
  return allowed.some((c) => c.path === command && (c.argsPattern !== undefined ? commandAllowed(input, [c]) : !args.some((a) => a.startsWith("-"))));
}

/** True when the command (and its arguments) match an allowlist entry exactly (adapters re-check this too). */
export function commandAllowed(input: Readonly<Record<string, unknown>>, allowed: NonNullable<PermissionRestrictions["commands"]>): boolean {
  const command = input["command"];
  if (typeof command !== "string" || command === "" || command.includes("\0")) return false;
  const args = Array.isArray(input["args"]) ? (input["args"] as unknown[]) : [];
  if (!args.every((a): a is string => typeof a === "string")) return false;
  const joined = args.join(" ");
  return allowed.some((c) => {
    if (c.path !== command) return false;
    if (c.argsPattern === undefined) return true;
    if (joined.length > ARGS_LIMIT) return false;
    try {
      return new RegExp(`^(?:${c.argsPattern})$`).test(joined);
    } catch {
      return false; // an invalid pattern matches nothing
    }
  });
}

/** First gate on the agent-supplied operation. Adapters re-enforce on the actual traffic (redirects, symlinks, argv). */
function violatesRestrictions(capabilityKey: string, r: PermissionRestrictions, input: Readonly<Record<string, unknown>>): string | undefined {
  if (capabilityKey === "browser.navigate" || (capabilityKey === "browser.download" && typeof input["url"] === "string")) {
    const url = input["url"];
    if (typeof url !== "string") return "a url is required";
    const check = checkUrlRestrictions(url, { urlAllow: r.urlAllow, urlDeny: r.urlDeny, allowInternal: r.allowInternal });
    return check.allowed ? undefined : check.reason;
  }
  if ((capabilityKey.startsWith("fs.") || capabilityKey.startsWith("host_fs.")) && r.paths !== undefined) {
    return pathAllowed(input["path"], r.paths) ? undefined : "the path is outside the sub-paths this grant allows";
  }
  if (capabilityKey.endsWith(".exec") && r.commands !== undefined) {
    return commandAllowed(input, r.commands) ? undefined : "the command is not allowed by this grant";
  }
  return undefined;
}

// ---- authorize -------------------------------------------------------------------------------------------------

export function authorize(i: AuthorizeInput): AuthorizeDecision {
  const { tool } = i;
  if (!tool.enabled || !i.assigned) return deny("NOT_AUTHORIZED", `no authorization for ${tool.key}`);
  if (tool.kind === "global") return { kind: "allow" };

  const capabilityKey = tool.kind === "mcp" ? MCP_CAPABILITY : tool.capabilityKey;
  if (capabilityKey === null || getCapability(capabilityKey) === undefined) return deny("CAPABILITY_UNKNOWN", `${tool.key} maps to no known capability`);

  const { resource } = i;
  if (tool.kind === "resource") {
    if (!resource) return deny("RESOURCE_NOT_IN_SCOPE", "no resource of the required type is available to this execution");
    if (!i.resourceInScope) return deny("RESOURCE_NOT_IN_SCOPE", "the resource is not in this execution's scope");
    if (tool.resourceType !== resource.type) return deny("NOT_AUTHORIZED", `${tool.key} cannot operate on a ${resource.type}`);
  }

  const grant = i.grant;
  const target = resource ? `access to ${resource.id}` : `access for ${tool.key}`;
  if (!grant) return deny("NOT_AUTHORIZED", `the agent has no ${target}`);
  if (grant.revoked) return deny("GRANT_REVOKED", `the agent's ${target} was revoked`);
  if (!grant.capabilities.includes(capabilityKey)) return deny("NOT_AUTHORIZED", `the grant does not include ${capabilityKey}`);
  if (resource && tool.kind === "resource" && !resource.capabilities.includes(capabilityKey)) return deny("NOT_AUTHORIZED", `the resource does not expose ${capabilityKey}`);

  const violation = violatesRestrictions(capabilityKey, grant.restrictions, i.input);
  if (violation !== undefined) return deny("RESTRICTION_VIOLATION", violation);

  // The resource's own enabled scope (host terminal): a command or directory the user never enabled is refused here, BEFORE
  // an approval is requested, so nobody is asked to approve something that could never run. The bridge re-checks it.
  if (capabilityKey === "host_terminal.exec" && resource?.scope) {
    const { commands, cwds } = resource.scope;
    if (commands !== undefined && !hostCommandAllowed(i.input, commands)) return deny("HOST_COMMAND_NOT_ALLOWED", "the command is not on the list enabled for this host terminal");
    const cwd = i.input["cwd"];
    if (cwds !== undefined && !(typeof cwd === "string" && cwd.startsWith("/") && !cwd.includes("\0") && cwds.some((d) => isInsideRoot(d, cwd)))) {
      return deny("HOST_CWD_NOT_ALLOWED", "the working directory is not one of the directories enabled for this host terminal");
    }
  }

  if (i.userControl) return { kind: "hold", reason: "user_control" };
  if (resource && resource.status !== "available") return { kind: "hold", reason: "resource_unavailable" };

  const need = resolveApprovalRequirement(capabilityKey, resource?.id ?? null, resource?.type ?? null, i.policies, tool.kind === "mcp" ? (tool.id ?? null) : null);
  if (need.requiresApproval) return { kind: "require_approval", policyId: need.policyId, capabilityKey, expiryS: need.expiryS, grantId: grant.id };
  return { kind: "allow", grantId: grant.id };
}
