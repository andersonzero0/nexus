import { z } from "zod";
import { ResolutionSchema } from "./manifest.js";

/** `env-agent` API inside the desktop container (contracts/environment-runtime.md §B). Coordinates are screen pixels. */
export const MAX_INPUT_ACTIONS_PER_SECOND = 50;
export const MAX_TYPE_TEXT_CHARS = 10_000;

const Point = z.object({ x: z.number().int(), y: z.number().int() });

export const DesktopInputSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("move"), x: z.number().int(), y: z.number().int() }),
  z.object({ action: z.literal("click"), x: z.number().int(), y: z.number().int(), button: z.enum(["left", "right", "middle"]).default("left"), count: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(1) }),
  z.object({ action: z.literal("drag"), from: Point, to: Point }),
  z.object({ action: z.literal("scroll"), x: z.number().int(), y: z.number().int(), dx: z.number().int().min(-100).max(100), dy: z.number().int().min(-100).max(100) }),
  z.object({ action: z.literal("key"), keys: z.array(z.string().regex(/^[A-Za-z0-9_+]{1,40}$/)).min(1).max(8) }),
  z.object({ action: z.literal("type"), text: z.string().max(MAX_TYPE_TEXT_CHARS), delayMs: z.number().int().min(0).max(500).optional() }),
]);
export type DesktopInput = z.input<typeof DesktopInputSchema>;
export type DesktopInputParsed = z.output<typeof DesktopInputSchema>;

export const ScreenshotRequestSchema = z.object({ format: z.enum(["webp", "png"]).default("webp"), scale: z.number().min(0.25).max(1).default(1) }).strict();
export type ScreenshotRequest = z.input<typeof ScreenshotRequestSchema>;

export const EnvAgentHealthSchema = z.object({ ready: z.boolean(), display: z.string(), resolution: ResolutionSchema.nullable(), chromium: z.enum(["running", "starting", "down"]) });
export type EnvAgentHealth = z.infer<typeof EnvAgentHealthSchema>;

export const CursorSchema = Point;
export const DesktopInputResultSchema = z.object({ ok: z.literal(true), cursor: Point });
export const BrowserEnsureResultSchema = z.object({ status: z.enum(["running", "starting", "down"]) });

/** Loopback port of the env-agent's filtering proxy; Chromium is forced through it (browser grant restrictions, ADR-0006). */
export const BROWSER_PROXY_PORT = 8899;

/** Grant restrictions the filtering proxy enforces on EVERY request Chromium makes, including redirect hops and subresources. */
export const BrowserPolicySchema = z
  .object({
    urlAllow: z.array(z.string().min(1).max(253)).max(200).optional(),
    urlDeny: z.array(z.string().min(1).max(253)).max(200).optional(),
    allowInternal: z.boolean().optional(),
  })
  .strict();
export type BrowserPolicy = z.infer<typeof BrowserPolicySchema>;

export const BrowserPolicyStateSchema = z.object({
  policy: BrowserPolicySchema,
  blocked: z.array(z.object({ url: z.string(), reason: z.string(), at: z.string() })),
});
export type BrowserPolicyState = z.infer<typeof BrowserPolicyStateSchema>;

// ---- filesystem + terminal of the environment workspace (US5, T205) --------------------------------------------

/** Every `/fs/*` and `/terminal/exec` path is relative to this directory inside the container; nothing outside is reachable. */
export const ENV_WORKSPACE_ROOT = "/config/workspace";
export const FS_MAX_READ_BYTES = 1024 * 1024;
export const FS_MAX_WRITE_BYTES = 4 * 1024 * 1024;
export const FS_MAX_LIST_ENTRIES = 2000;
export const TERMINAL_MAX_OUTPUT_BYTES = 256 * 1024;
export const TERMINAL_MAX_TIMEOUT_S = 300;

/** A path relative to the workspace root. Absolute paths, `..` segments and NUL bytes are refused by the env-agent. */
export const WorkspacePathSchema = z.string().max(4096);

export const FsListRequestSchema = z.object({ path: WorkspacePathSchema.default(".") }).strict();
export const FsListEntrySchema = z.object({ name: z.string(), kind: z.enum(["file", "directory", "symlink", "other"]), size: z.number().int().nonnegative(), mtime: z.string() });
export const FsListResultSchema = z.object({ entries: z.array(FsListEntrySchema), truncated: z.boolean() });
export type FsListResult = z.infer<typeof FsListResultSchema>;

export const FsReadRequestSchema = z.object({ path: WorkspacePathSchema, maxBytes: z.number().int().min(1).max(FS_MAX_READ_BYTES).default(FS_MAX_READ_BYTES) }).strict();
export const FsReadResultSchema = z.object({ content: z.string(), encoding: z.enum(["utf8", "base64"]), size: z.number().int().nonnegative(), truncated: z.boolean() });
export type FsReadResult = z.infer<typeof FsReadResultSchema>;

export const FsWriteRequestSchema = z.object({ path: WorkspacePathSchema, content: z.string().max(FS_MAX_WRITE_BYTES), encoding: z.enum(["utf8", "base64"]).default("utf8"), mode: z.enum(["create", "overwrite"]).default("overwrite") }).strict();
export const FsWriteResultSchema = z.object({ bytesWritten: z.number().int().nonnegative() });
export type FsWriteResult = z.infer<typeof FsWriteResultSchema>;

export const FsDeleteRequestSchema = z.object({ path: WorkspacePathSchema }).strict();

export const TerminalExecRequestSchema = z
  .object({
    command: z.string().min(1).max(4096),
    args: z.array(z.string().max(8192)).max(256).default([]),
    cwd: WorkspacePathSchema.default("."),
    timeoutS: z.number().int().min(1).max(TERMINAL_MAX_TIMEOUT_S).default(30),
  })
  .strict();
export type TerminalExecRequest = z.input<typeof TerminalExecRequestSchema>;
export const TerminalExecResultSchema = z.object({ exitCode: z.number().int().nullable(), signal: z.string().nullable(), stdout: z.string(), stderr: z.string(), truncated: z.boolean(), timedOut: z.boolean(), durationMs: z.number().int().nonnegative() });
export type TerminalExecResult = z.infer<typeof TerminalExecResultSchema>;
