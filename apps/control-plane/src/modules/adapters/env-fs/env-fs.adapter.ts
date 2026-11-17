import { FsListResultSchema, FsReadResultSchema, FsWriteResultSchema } from "@nexus/contracts";
import { pathAllowed } from "@nexus/domain";
import { fail, textResult, type AdapterContext, type AuthorizedOperation, type OperationResult, type ResourceAdapter, type ResourceHealth, type ResourceRecord } from "../adapter.js";
import { agentError, agentTarget, envAgentHealth } from "../env-agent-support.js";
import { callEnvAgent } from "../env-agent.http.js";

const CALL_TIMEOUT_MS = 30_000;

/**
 * The environment's filesystem (T206): `fs.list|read|write|delete` against the env-agent, which confines every path to
 * `/config/workspace` (no absolute paths, `..`, or symlinks). The gateway has already authorized the call; this adapter
 * additionally re-checks the grant's `paths` restriction on the ACTUAL input (defence in depth, never trusting upstream).
 * File content is untrusted data: it goes back to the model as text and is never interpreted by the platform.
 */
export class EnvFsAdapter implements ResourceAdapter {
  readonly type = "filesystem" as const;
  readonly toolKeys = ["fs.list", "fs.read", "fs.write", "fs.delete"] as const;

  async execute(ctx: AdapterContext, op: AuthorizedOperation): Promise<OperationResult> {
    const path = typeof op.input["path"] === "string" ? op.input["path"] : "";
    // A grant restricted to sub-paths cannot reach the workspace root (not even to list it): only the sub-paths it names.
    if (op.restrictions.paths !== undefined && !pathAllowed(path, op.restrictions.paths)) {
      return fail("RESTRICTION_VIOLATION", "the path is outside the sub-paths this grant allows");
    }
    let t: { url: string; token: string };
    try {
      t = await agentTarget(ctx, op.resource);
    } catch {
      return fail("RESOURCE_UNAVAILABLE", "The environment is not reachable", true);
    }
    const timeout = Math.max(1000, Math.min(CALL_TIMEOUT_MS, op.deadline.getTime() - Date.now()));
    const call = (route: string, body: unknown) => callEnvAgent(t.url, t.token, "POST", route, body, timeout, op.signal);
    try {
      switch (op.toolKey) {
        case "fs.list": {
          const res = await call("/fs/list", { path });
          if (res.status !== 200) return agentFail(res.body, res.status);
          const out = FsListResultSchema.parse(JSON.parse(res.body.toString("utf8")));
          const lines = out.entries.map((e) => `${e.kind}\t${String(e.size)}\t${e.name}`);
          return textResult(lines.length > 0 ? lines.join("\n") : "(empty directory)", { entries: out.entries.length }, undefined, out.truncated);
        }
        case "fs.read": {
          const res = await call("/fs/read", { path });
          if (res.status !== 200) return agentFail(res.body, res.status);
          const out = FsReadResultSchema.parse(JSON.parse(res.body.toString("utf8")));
          const text = out.encoding === "base64" ? `[binary file, ${String(out.size)} bytes, base64]\n${out.content}` : out.content;
          return textResult(text, { size: out.size, encoding: out.encoding }, undefined, out.truncated);
        }
        case "fs.write": {
          const content = typeof op.input["content"] === "string" ? op.input["content"] : "";
          const res = await call("/fs/write", { path, content });
          if (res.status !== 200) return agentFail(res.body, res.status);
          const out = FsWriteResultSchema.parse(JSON.parse(res.body.toString("utf8")));
          return textResult(`wrote ${String(out.bytesWritten)} bytes to ${path}`, { bytesWritten: out.bytesWritten });
        }
        case "fs.delete": {
          const res = await call("/fs/delete", { path });
          if (res.status !== 204 && res.status !== 200) return agentFail(res.body, res.status);
          return textResult(`deleted ${path}`);
        }
        default:
          return fail("TOOL_UNAVAILABLE", `${op.toolKey} is not a filesystem tool`);
      }
    } catch (e) {
      return fail("RESOURCE_UNAVAILABLE", e instanceof Error ? e.message : "filesystem call failed", true);
    }
  }

  health(ctx: AdapterContext, resource: ResourceRecord): Promise<ResourceHealth> {
    return envAgentHealth(ctx, resource);
  }
}

function agentFail(body: Buffer, status: number): OperationResult {
  const e = agentError(body, status);
  return fail(e.code, e.message, status >= 500 && e.code !== "FS_ERROR");
}
