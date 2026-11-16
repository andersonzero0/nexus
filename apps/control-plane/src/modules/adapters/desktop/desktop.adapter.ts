import { EnvAgentHealthSchema, type DesktopInput } from "@nexus/contracts";
import { callEnvAgent } from "../env-agent.http.js";
import { fail, textResult, type AdapterContext, type AuthorizedOperation, type CapturedImage, type InputActivity, type OperationResult, type ResourceAdapter, type ResourceHealth, type ResourceRecord } from "../adapter.js";

const SCREENSHOT_TIMEOUT_MS = 20_000;
const INPUT_TIMEOUT_MS = 30_000;

const num = (v: unknown): number => (typeof v === "number" ? v : 0);

/** Maps the agent-facing `desktop.mouse` input to the env-agent action plus the overlay activity for the live view. */
export function mouseAction(input: Readonly<Record<string, unknown>>): { action: DesktopInput; activity: InputActivity } | { error: string } {
  const x = num(input["x"]);
  const y = num(input["y"]);
  switch (input["action"]) {
    case "move":
      return { action: { action: "move", x, y }, activity: { kind: "move", x, y } };
    case "click":
      return { action: { action: "click", x, y, button: "left", count: 1 }, activity: { kind: "click", x, y } };
    case "double_click":
      return { action: { action: "click", x, y, button: "left", count: 2 }, activity: { kind: "click", x, y } };
    case "right_click":
      return { action: { action: "click", x, y, button: "right", count: 1 }, activity: { kind: "click", x, y } };
    case "drag":
      if (typeof input["toX"] !== "number" || typeof input["toY"] !== "number") return { error: "drag needs toX and toY" };
      return { action: { action: "drag", from: { x, y }, to: { x: input["toX"], y: input["toY"] } }, activity: { kind: "drag", x, y } };
    case "scroll":
      return { action: { action: "scroll", x, y, dx: 0, dy: Math.max(-100, Math.min(100, num(input["scrollY"]))) }, activity: { kind: "scroll", x, y } };
    default:
      return { error: "unknown mouse action" };
  }
}

export class DesktopAdapter implements ResourceAdapter {
  readonly type = "desktop" as const;
  readonly toolKeys = ["desktop.screenshot", "desktop.mouse", "desktop.keyboard"] as const;

  private async target(ctx: AdapterContext, resource: ResourceRecord): Promise<{ url: string; token: string }> {
    if (!resource.environmentId) throw new Error("desktop resource has no environment");
    const [eps, token] = await Promise.all([ctx.environments.endpointsFor(resource.environmentId), ctx.environments.agentToken(resource.environmentId)]);
    return { url: eps.envAgentUrl, token };
  }

  async execute(ctx: AdapterContext, op: AuthorizedOperation): Promise<OperationResult> {
    let t: { url: string; token: string };
    try {
      t = await this.target(ctx, op.resource);
    } catch {
      return fail("RESOURCE_UNAVAILABLE", "The desktop environment is not reachable", true);
    }
    const timeout = Math.max(1000, Math.min(INPUT_TIMEOUT_MS, op.deadline.getTime() - Date.now()));
    try {
      if (op.toolKey === "desktop.screenshot") {
        const shot = await this.shoot(t, typeof op.input["scale"] === "number" ? op.input["scale"] : 0.5, op.signal);
        return { ok: true, content: [{ type: "image", mediaType: shot.contentType, dataBase64: shot.data.toString("base64") }], display: { width: shot.width, height: shot.height }, truncated: false };
      }
      let action: DesktopInput;
      let activity: InputActivity;
      if (op.toolKey === "desktop.mouse") {
        const m = mouseAction(op.input);
        if ("error" in m) return fail("INVALID_INPUT", m.error);
        ({ action, activity } = m);
      } else {
        const keys = op.input["keys"];
        const text = op.input["text"];
        if (Array.isArray(keys)) {
          action = { action: "key", keys: keys.map(String) };
          activity = { kind: "key", keys: keys.map(String) };
        } else if (typeof text === "string") {
          action = { action: "type", text };
          activity = { kind: "type", textMasked: `••• (${String(text.length)} characters)` };
        } else return fail("INVALID_INPUT", "keyboard needs keys or text");
      }
      const res = await callEnvAgent(t.url, t.token, "POST", "/desktop/input", action, timeout, op.signal);
      if (res.status !== 200) return fail("DESKTOP_COMMAND_FAILED", agentMessage(res.body, res.status), res.status >= 500);
      return textResult(`ok: ${activity.kind}`, { activity }, [activity]);
    } catch (e) {
      return fail("RESOURCE_UNAVAILABLE", e instanceof Error ? e.message : "desktop call failed", true);
    }
  }

  private async shoot(t: { url: string; token: string }, scale: number, signal?: AbortSignal): Promise<CapturedImage> {
    const res = await callEnvAgent(t.url, t.token, "POST", "/desktop/screenshot", { format: "webp", scale }, SCREENSHOT_TIMEOUT_MS, signal);
    if (res.status !== 200) throw new Error(agentMessage(res.body, res.status));
    const header = (n: string): number => Number(Array.isArray(res.headers[n]) ? res.headers[n][0] : res.headers[n]);
    const width = header("x-width");
    const height = header("x-height");
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) throw new Error("screenshot has no dimensions");
    return { data: res.body, contentType: String(res.headers["content-type"]).startsWith("image/png") ? "image/png" : "image/webp", width, height };
  }

  async capture(ctx: AdapterContext, resource: ResourceRecord): Promise<CapturedImage> {
    return this.shoot(await this.target(ctx, resource), 0.5);
  }

  async health(ctx: AdapterContext, resource: ResourceRecord): Promise<ResourceHealth> {
    try {
      const t = await this.target(ctx, resource);
      const res = await callEnvAgent(t.url, t.token, "GET", "/health", undefined, 5000);
      if (res.status === 401) return { status: "unauthorized", reason: "env-agent rejected the token" };
      const parsed = EnvAgentHealthSchema.safeParse(JSON.parse(res.body.toString("utf8")));
      return parsed.success && parsed.data.ready ? { status: "available" } : { status: "unavailable", reason: "env-agent is not ready" };
    } catch {
      return { status: "disconnected", reason: "env-agent is not reachable" };
    }
  }
}

export function agentMessage(body: Buffer, status: number): string {
  try {
    const j = JSON.parse(body.toString("utf8")) as { error?: { message?: unknown } };
    if (typeof j.error?.message === "string") return j.error.message.slice(0, 300);
  } catch {
    // not JSON
  }
  return `env-agent answered ${String(status)}`;
}
