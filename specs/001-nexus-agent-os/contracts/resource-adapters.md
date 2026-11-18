# Contract: Resource Adapters, Capability Catalog, Tool Catalog, Host Bridge, MCP

Resource adapters live in `apps/control-plane/src/modules/adapters/*` and are **only** invocable by the
Tool Gateway (dependency-cruiser rule). Adding a resource type = new adapter + catalog entries; no
changes to agents, executions, or permissions (Principle IV, FR-009 analogue for resources).

## Adapter interface

```ts
interface ResourceAdapter<T extends ResourceType = ResourceType> {
  readonly type: T;
  /** Capabilities this adapter implements (subset of catalog for T). */
  readonly capabilities: readonly CapabilityKey[];
  /** Tool definitions bound to those capabilities (seeded into `tools`). */
  tools(): readonly ResourceToolDefinition[];
  /** Executes an operation the gateway has ALREADY authorized. Never re-reads grants. */
  execute(ctx: AdapterContext, op: AuthorizedOperation): Promise<OperationResult>;
  /** Liveness for status (available / unavailable / disconnected / unauthorized). */
  health(resource: ResourceRecord): Promise<ResourceHealth>;
  /** After-action visual capture for visual resources. */
  capture?(resource: ResourceRecord): Promise<CapturedImage>;
}

type AuthorizedOperation = {
  invocationId: string; executionId: string; agentId: string;
  resource: ResourceRecord; toolKey: string; capabilityKey: CapabilityKey;
  input: unknown;                 // schema-validated
  restrictions: GrantRestrictions;
  deadline: Date;                 // timeout (default 60 s; per tool override)
  signal: AbortSignal;            // aborted on execution cancel
};

type OperationResult =
  | { ok: true; content: ToolResultForModel["content"]; display: unknown; truncated: boolean; inputActivity?: InputActivity[] }
  | { ok: false; error: { code: string; message: string; retryable: boolean } };
```

Output limits: content returned to the model ≤ 32 KB text (truncated with marker and `truncated: true`);
binary content only as images; full output (≤ 10 MB) stored as a blob (spec edge case: oversized output).
All adapter output is **untrusted** (Principle I): schema-checked, size-capped, and never interpreted as
instructions by the platform.

## Capability catalog (`packages/contracts/src/catalog/capabilities.ts`)

| Key | Resource type | Access | Sensitivity | Default requires approval | Milestone |
|---|---|---|---|---|---|
| `desktop.view` | desktop | read | low | no | M1 |
| `desktop.input` | desktop | write | medium | no | M1 |
| `browser.navigate` | browser | read | low | no | M1 |
| `browser.read` | browser | read | low | no | M1 |
| `browser.interact` | browser | write | medium | no | M1 |
| `browser.download` | browser | write | high | yes | M1 |
| `terminal.exec` | terminal (env) | write | medium | no | M2 |
| `fs.read` | filesystem (env) | read | low | no | M2 |
| `fs.write` | filesystem (env) | write | medium | no | M2 |
| `fs.delete` | filesystem (env) | write | high | yes | M2 |
| `host_fs.read` | host_filesystem | read | medium | no | M3 |
| `host_fs.write` | host_filesystem | write | high | **yes** | M3 |
| `host_fs.delete` | host_filesystem | write | high | **yes** | M3 |
| `host_terminal.exec` | host_terminal | write | high | **yes** | M3 |
| `mcp.invoke` | mcp_server | write | medium | no (per-tool policy allowed) | M3 |

Defaults match the spec assumption (host write/command and file deletion require approval; browsing and
reading inside managed environments do not). Users can change every default (FR-040).

## Tool catalog (built-in)

| Tool key | Kind | Capability | Input (summary) | Visual | Safe to retry |
|---|---|---|---|---|---|
| `clock.now` | global | — | `{ timezone? }` | no | yes |
| `calculator.evaluate` | global | — | `{ expression }` (safe math parser, no eval) | no | yes |
| `memory.save` | global (only if `memory_mode=persistent`) | — | `{ content }` | no | no |
| `memory.search` | global (only if persistent) | — | `{ query }` | no | yes |
| `desktop.screenshot` | resource | `desktop.view` | `{ resourceId?, scale? }` | yes | yes |
| `desktop.mouse` | resource | `desktop.input` | `DesktopInput` (move/click/drag/scroll) | yes | no |
| `desktop.keyboard` | resource | `desktop.input` | `{ keys[] } \| { text }` (`text` sensitive-maskable) | yes | no |
| `browser.navigate` | resource | `browser.navigate` | `{ resourceId?, url }` (http/https only) | yes | yes |
| `browser.read_page` | resource | `browser.read` | `{ resourceId?, mode: "text"\|"accessibility", maxChars? }` | no | yes |
| `browser.screenshot` | resource | `browser.read` | `{ resourceId?, fullPage? }` | yes | yes |
| `browser.click` | resource | `browser.interact` | `{ resourceId?, selector? \| ref? \| {x,y} }` | yes | no |
| `browser.type` | resource | `browser.interact` | `{ resourceId?, selector? \| ref?, text, submit? }` (`text` sensitive-maskable) | yes | no |
| `browser.select` | resource | `browser.interact` | `{ resourceId?, selector \| ref, value }` | yes | no |
| `browser.press` | resource | `browser.interact` | `{ resourceId?, keys }` | yes | no |
| `browser.download` | resource | `browser.download` | `{ resourceId?, url \| ref }` → saved in env workspace | no | no |
| `terminal.exec` (M2) | resource | `terminal.exec` | `{ resourceId?, command, args[], cwd? }` | no | no |
| `fs.list` / `fs.read` (M2) | resource | `fs.read` | `{ resourceId?, path }` | no | yes |
| `fs.write` (M2) | resource | `fs.write` | `{ resourceId?, path, content }` | no | no |
| `fs.delete` (M2) | resource | `fs.delete` | `{ resourceId?, path }` | no | no |
| `host_fs.*` (M3) | resource | `host_fs.*` | as `fs.*`, against host folder resources | no | per op |
| `host_terminal.exec` (M3) | resource | `host_terminal.exec` | `{ resourceId?, command, args[], cwd }` | no | no |
| `mcp.<integration>.<tool>` (M3) | mcp | `mcp.invoke` | MCP tool `inputSchema` | no | no (unless MCP annotation `idempotentHint`) |

`resourceId` may be omitted only when exactly one in-scope resource of that type is granted; otherwise
the gateway fails with `RESOURCE_AMBIGUOUS` listing candidates.

There is deliberately **no** tool for: changing permissions, approval policies, agent configuration,
credentials, environments, or resources (FR-037).

## Grant restrictions (evaluated by `authorize`)

```ts
type GrantRestrictions = {
  urlAllow?: string[];          // glob host patterns for browser.navigate (empty = any http/https)
  urlDeny?: string[];
  paths?: string[];             // relative subpaths within a filesystem/host folder root
  commands?: Array<{ path: string; argsPattern?: string }>;   // subset of resource allowlist
};
```

## Host Bridge API (M3)

Transport: HTTP over Unix socket `$NEXUS_DATA/run/host-bridge.sock` (`0600`), bearer token held by the
control plane. Base `/v1`. The bridge loads its enabled capabilities from the control plane at start and
on change; **it re-validates scope on every call** (defense in depth).

| Method | Path | Request | Response |
|---|---|---|---|
| GET | `/health` | — | `{ ready, capabilities: string[] }` |
| POST | `/fs/:resourceId/list` | `{ path }` | `{ entries: [{name, kind, size, mtime}] }` |
| POST | `/fs/:resourceId/read` | `{ path, maxBytes? }` | `{ content, encoding, truncated }` |
| POST | `/fs/:resourceId/write` | `{ path, content, encoding, mode: "create"\|"overwrite" }` | `{ bytesWritten }` |
| POST | `/fs/:resourceId/delete` | `{ path }` | `204` |
| POST | `/terminal/:resourceId/exec` | `{ command, args[], cwd, timeoutS }` | `{ exitCode, stdout, stderr, truncated, durationMs }` |

Errors: `HOST_PATH_OUTSIDE_ROOT`, `HOST_SYMLINK_ESCAPE`, `HOST_COMMAND_NOT_ALLOWED`,
`HOST_CWD_NOT_ALLOWED`, `HOST_CAPABILITY_DISABLED`, `HOST_TIMEOUT`.

Path confinement algorithm (FR-032): normalize → reject absolute paths and NUL bytes → join with root →
`realpath` (of parent for creates) → require `== root || startsWith(root + sep)` → open final component
with `O_NOFOLLOW` → `readlink(/proc/self/fd/<fd>)` re-check → operate on the fd.

## MCP adapter (M3)

- Client: official `@modelcontextprotocol/sdk`, Streamable HTTP transport, per-integration session.
- Discovery (`tools/list`) on register/refresh → upsert `tools` rows (`kind=mcp`), new tools **ungranted**.
- Invocation (`tools/call`) only after gateway authorization with an active **tool grant** for that
  agent; timeout 60 s; unreachable → resource `disconnected`, call fails fast with `INTEGRATION_UNREACHABLE`.
- Results: `content` blocks mapped to `ToolResultForModel` (text/image only; others summarized);
  `structuredContent` validated against `outputSchema` when declared; invalid/malformed → `failed`
  `MCP_INVALID_OUTPUT` with the validation error, execution continues (US9-AS4).
- Server-provided descriptions are shown to the model as tool descriptions but never grant anything.
