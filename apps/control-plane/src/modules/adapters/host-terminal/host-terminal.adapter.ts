import { BridgeTerminalExecResultSchema, HostTerminalConfigSchema } from "@nexus/contracts";
import { commandAllowed } from "@nexus/domain";
import { fail, textResult, type AdapterContext, type AuthorizedOperation, type OperationResult, type ResourceAdapter, type ResourceHealth, type ResourceRecord } from "../adapter.js";
import { callBridge, hostHealth } from "../host-support.js";

/**
 * The restricted host terminal (T242): `host_terminal.exec` runs ONE allowlisted program with an argv array (no shell) in
 * one of the enabled working directories. The grant's `commands` restriction is re-checked here (a subset of the resource
 * allowlist) and the bridge re-checks the resource allowlist, the directory and the timeout. A non-zero exit code is a
 * normal result the model sees; a rejected or timed-out command is a failure.
 */
export class HostTerminalAdapter implements ResourceAdapter {
  readonly type = "host_terminal" as const;
  readonly toolKeys = ["host_terminal.exec"] as const;

  async execute(ctx: AdapterContext, op: AuthorizedOperation): Promise<OperationResult> {
    const command = typeof op.input["command"] === "string" ? op.input["command"] : "";
    const args = Array.isArray(op.input["args"]) ? op.input["args"].filter((a): a is string => typeof a === "string") : [];
    const cwd = typeof op.input["cwd"] === "string" ? op.input["cwd"] : "";
    if (op.restrictions.commands !== undefined && !commandAllowed({ command, args }, op.restrictions.commands)) {
      return fail("RESTRICTION_VIOLATION", "the command is not allowed by this grant");
    }
    const cfg = HostTerminalConfigSchema.safeParse(op.resource.config);
    // The bridge kills the command at `timeoutS`; leave room to receive its answer before the gateway's own deadline.
    const left = Math.floor((op.deadline.getTime() - Date.now()) / 1000) - 8;
    const timeoutS = Math.max(1, Math.min(cfg.success ? cfg.data.timeoutS : 30, left));
    const r = await callBridge(ctx, { kind: "terminal", resourceId: op.resource.id, body: { command, args, cwd, timeoutS }, timeoutMs: (timeoutS + 10) * 1000, signal: op.signal });
    if (!r.ok) return r.result;
    const out = BridgeTerminalExecResultSchema.parse(r.body);
    const head = out.signal ? `killed by signal ${out.signal}` : `exit code: ${String(out.exitCode)}`;
    const text = [head, out.stdout.length > 0 ? `--- stdout ---\n${out.stdout}` : "", out.stderr.length > 0 ? `--- stderr ---\n${out.stderr}` : "", out.truncated ? "[output truncated]" : ""].filter((x) => x !== "").join("\n");
    return textResult(text, { exitCode: out.exitCode, durationMs: out.durationMs }, undefined, out.truncated);
  }

  health(ctx: AdapterContext, resource: ResourceRecord): Promise<ResourceHealth> {
    return hostHealth(ctx, resource);
  }
}
