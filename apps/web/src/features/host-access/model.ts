import type { HostCommand, HostFolderCreate, HostResource, HostTerminalCreate, ValidationIssue } from "@nexus/contracts";

/** Pure form logic for host access (no React): validation, parsing and wording. The server validates everything again. */
export type FolderField = "name" | "path";
export type TerminalField = "name" | "commands" | "cwds" | "timeoutS";

export interface FolderForm {
  name: string;
  path: string;
  mode: "ro" | "rw";
}
export interface TerminalForm {
  name: string;
  /** One command per line: `/usr/bin/ls`, or `/usr/bin/git :: status|log` to limit its arguments (a regular expression). */
  commands: string;
  /** One directory per line; commands may run there and in its subfolders. */
  cwds: string;
  timeoutS: string;
}

export const DEFAULT_TIMEOUT_S = 30;
export const EMPTY_FOLDER: FolderForm = { name: "", path: "", mode: "ro" };
export const EMPTY_TERMINAL: TerminalForm = { name: "", commands: "", cwds: "", timeoutS: String(DEFAULT_TIMEOUT_S) };

const ARGS_SEPARATOR = " :: ";
const looksAbsolute = (p: string): boolean => p.startsWith("/") || p === "~" || p.startsWith("~/");
const lines = (text: string): string[] => text.split("\n").map((l) => l.trim()).filter((l) => l !== "");

export function buildFolderBody(v: FolderForm): { body: HostFolderCreate } | { errors: Partial<Record<FolderField, string>> } {
  const errors: Partial<Record<FolderField, string>> = {};
  const name = v.name.trim();
  const path = v.path.trim();
  if (!name) errors.name = "Name is required.";
  else if (name.length > 80) errors.name = "Name must be at most 80 characters.";
  if (!path) errors.path = "Enter the full path of the folder.";
  else if (!looksAbsolute(path)) errors.path = "Use the full path, starting with / (or ~/ for your home folder).";
  else if (path === "/") errors.path = "The whole computer cannot be shared. Pick a specific folder.";
  if (Object.keys(errors).length > 0) return { errors };
  return { body: { name, path, mode: v.mode } };
}

export function parseCommands(text: string): { commands: HostCommand[] } | { error: string } {
  const commands: HostCommand[] = [];
  for (const line of lines(text)) {
    const split = /^(.*?)\s+::(?:\s+(.*))?$/.exec(line);
    const path = (split ? (split[1] ?? "") : line).trim();
    const pattern = split ? (split[2] ?? "").trim() : undefined;
    if (!path.startsWith("/")) return { error: `"${path}" must be the full path of a program, starting with / (for example /usr/bin/ls).` };
    if (pattern !== undefined) {
      if (pattern === "") return { error: `"${path}": the arguments pattern after "::" is empty.` };
      try {
        new RegExp(`^(?:${pattern})$`);
      } catch {
        return { error: `"${path}": the arguments pattern is not a valid regular expression.` };
      }
    }
    commands.push(pattern === undefined ? { path } : { path, argsPattern: pattern });
  }
  return { commands };
}

export function buildTerminalBody(v: TerminalForm): { body: HostTerminalCreate } | { errors: Partial<Record<TerminalField, string>> } {
  const errors: Partial<Record<TerminalField, string>> = {};
  const name = v.name.trim();
  if (!name) errors.name = "Name is required.";
  else if (name.length > 80) errors.name = "Name must be at most 80 characters.";
  const parsed = parseCommands(v.commands);
  if ("error" in parsed) errors.commands = parsed.error;
  else if (parsed.commands.length === 0) errors.commands = "List at least one command.";
  else if (parsed.commands.length > 50) errors.commands = "At most 50 commands.";
  const cwds = lines(v.cwds);
  const badCwd = cwds.find((d) => !looksAbsolute(d) || d === "/");
  if (cwds.length === 0) errors.cwds = "List at least one folder the commands may run in.";
  else if (badCwd !== undefined) errors.cwds = badCwd === "/" ? "The whole computer cannot be used. Pick a specific folder." : `"${badCwd}" must be a full path, starting with / (or ~/).`;
  else if (cwds.length > 20) errors.cwds = "At most 20 folders.";
  const timeout = Number(v.timeoutS);
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 300) errors.timeoutS = "Enter a whole number of seconds from 1 to 300.";
  if (Object.keys(errors).length > 0 || "error" in parsed) return { errors };
  return { body: { name, allowedCommands: parsed.commands, allowedCwds: cwds, timeoutS: timeout } };
}

export const describeCommand = (c: HostCommand): string => (c.argsPattern === undefined ? c.path : `${c.path}${ARGS_SEPARATOR}${c.argsPattern}`);

/** What an agent may do with this capability, in plain words (shown on the card and in the revoke dialog). */
export function describeAccess(r: HostResource): string {
  if (r.type === "host_filesystem") return r.config.mode === "ro" ? "Agents can read files here. They cannot change or delete anything." : "Agents can read, write and delete files here. Writing and deleting ask you first by default.";
  return "Agents can run only the commands listed here, only in the folders listed here. Every command asks you first by default.";
}

export const BRIDGE_LABEL: Record<"up" | "down" | "disabled", { label: string; tone: "success" | "danger" | "neutral" }> = {
  disabled: { label: "Nothing is shared, so the host bridge is not needed", tone: "neutral" },
  up: { label: "Host bridge running", tone: "success" },
  down: { label: "Host bridge not reachable. Shared items are paused", tone: "danger" },
};

export const agentsLabel = (n: number): string => (n === 0 ? "No agent has access yet" : `${String(n)} ${n === 1 ? "agent has" : "agents have"} access`);

/** Maps the server's validation issues onto form fields (first message per field), so a refusal appears next to what to fix. */
function serverErrors<F extends string>(issues: readonly ValidationIssue[], fieldOf: Readonly<Record<string, F>>): Partial<Record<F, string>> {
  const out: Partial<Record<F, string>> = {};
  for (const i of issues) {
    const field = fieldOf[String(i.path[0] ?? "")];
    if (field !== undefined && out[field] === undefined) out[field] = i.message.charAt(0).toUpperCase() + i.message.slice(1);
  }
  return out;
}
export const folderServerErrors = (issues: readonly ValidationIssue[]): Partial<Record<FolderField, string>> => serverErrors<FolderField>(issues, { name: "name", path: "path" });
export const terminalServerErrors = (issues: readonly ValidationIssue[]): Partial<Record<TerminalField, string>> =>
  serverErrors<TerminalField>(issues, { name: "name", allowedCommands: "commands", allowedCwds: "cwds", timeoutS: "timeoutS" });
