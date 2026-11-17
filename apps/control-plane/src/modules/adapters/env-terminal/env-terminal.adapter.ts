import { TerminalExecResultSchema } from "@nexus/contracts";
import { commandAllowed } from "@nexus/domain";
import { fail, textResult, type AdapterContext, type AuthorizedOperation, type OperationResult, type ResourceAdapter, type ResourceHealth, type ResourceRecord } from "../adapter.js";
import { agentError, agentTarget, envAgentHealth } from "../env-agent-support.js";
import { callEnvAgent } from "../env-agent.http.js";

const MAX_COMMAND_S = 50;

/**
 * The environment's terminal (T206): `terminal.exec` runs ONE program with an argv array (no shell) inside the
 * environment, in the workspace, with a scrubbed environment and a hard timeout (enforced by the env-agent). A
 * non-zero exit code is a normal result the model sees; only a command that could not run is a failure.
 */
export class EnvTerminalAdapter implements ResourceAdapter {
  readonly type = "terminal" as const;
  readonly toolKeys = ["terminal.exec"] as const;

  async execute(ctx: AdapterContext, op: AuthorizedOperation): Promise<OperationResult> {
    const command = typeof op.input["command"] === "string" ? op.input["command"] : "";
    const args = Array.isArray(op.input["args"]) ? op.input["args"].filter((a): a is string => typeof a === "string") : [];
    const cwd = typeof op.input["cwd"] === "string" && op.input["cwd"] !== "" ? op.input["cwd"] : ".";
    if (op.restrictions.commands !== undefined && !commandAllowed({ command, args }, op.restrictions.commands)) {
      return fail("RESTRICTION_VIOLATION", "the command is not allowed by this grant");
    }
    let t: { url: string; token: string };
    try {
      t = await agentTarget(ctx, op.resource);
    } catch {
      return fail("RESOURCE_UNAVAILABLE", "The environment is not reachable", true);
    }
    // The env-agent kills the command at `timeoutS`; leave room to receive its answer before the gateway's own deadline.
    const left = Math.floor((op.deadline.getTime() - Date.now()) / 1000) - 8;
    const timeoutS = Math.max(1, Math.min(MAX_COMMAND_S, left));
    try {
      const res = await callEnvAgent(t.url, t.token, "POST", "/terminal/exec", { command, args, cwd, timeoutS }, (timeoutS + 10) * 1000, op.signal);
      if (res.status !== 200) {
        const e = agentError(res.body, res.status);
        return fail(e.code, e.message, res.status >= 500);
      }
      const out = TerminalExecResultSchema.parse(JSON.parse(res.body.toString("utf8")));
      const head = out.timedOut ? `TIMED OUT after ${String(timeoutS)} s (the command was killed)` : out.signal ? `killed by signal ${out.signal}` : `exit code: ${String(out.exitCode)}`;
      const text = [head, out.stdout.length > 0 ? `--- stdout ---\n${out.stdout}` : "", out.stderr.length > 0 ? `--- stderr ---\n${out.stderr}` : "", out.truncated ? "[output truncated]" : ""].filter((x) => x !== "").join("\n");
      return textResult(text, { exitCode: out.exitCode, timedOut: out.timedOut, durationMs: out.durationMs }, undefined, out.truncated);
    } catch (e) {
      return fail("RESOURCE_UNAVAILABLE", e instanceof Error ? e.message : "terminal call failed", true);
    }
  }

  health(ctx: AdapterContext, resource: ResourceRecord): Promise<ResourceHealth> {
    return envAgentHealth(ctx, resource);
  }
}
