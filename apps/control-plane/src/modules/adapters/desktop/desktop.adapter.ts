import { EnvAgentHealthSchema, type DesktopInput } from "@nexus/contracts";
import { callEnvAgent } from "../env-agent.http.js";
import { fail, textResult, type AdapterContext, type AuthorizedOperation, type CapturedImage, type InputActivity, type OperationResult, type ResourceAdapter, type ResourceHealth, type ResourceRecord } from "../adapter.js";

const SCREENSHOT_TIMEOUT_MS = 20_000;
const INPUT_TIMEOUT_MS = 30_000;
/** Time the screen gets to react to a click or a key before the picture that follows it is taken. */
const SETTLE_MS = 400;

const num = (v: unknown): number => (typeof v === "number" ? v : 0);

/**
 * The agent points at the screenshot it was shown, which is `scale` times the real screen (default 0.5). A position taken from it is
 * divided by that scale here, so a click lands where the agent saw the element and not at half the distance.
 */
export function toScreenSpace(input: Readonly<Record<string, unknown>>, scale: number): Record<string, unknown> {
  if (!(scale > 0) || scale === 1) return { ...input };
  const out: Record<string, unknown> = { ...input };
  for (const key of ["x", "y", "toX", "toY"]) {
    const v = input[key];
    if (typeof v === "number") out[key] = Math.round(v / scale);
  }
  return out;
}

/**
 * How the agent names a place on the screen. `pixels`: pixels of the screenshot it was shown (converted by that screenshot's scale).
 * `grid`: a 0-1000 grid laid over the picture (0,0 top-left, 1000,1000 bottom-right), the frame Gemini and Qwen-VL are trained on, which does not
 * depend on the size the picture reaches the model at.
 */
export type CoordinateSpace = "pixels" | "grid";
export const GRID = 1000;

/** A position outside the grid is refused, not pulled to the edge: a click at 99999 landing on the screen corner and answering ok is the silent wrong action. */
export function gridError(input: Readonly<Record<string, unknown>>): string | undefined {
  const bad = ["x", "y", "toX", "toY"].filter((k) => typeof input[k] === "number" && ((input[k]) < 0 || (input[k]) > GRID));
  return bad.length > 0 ? `${bad.join(", ")} must be between 0 and ${String(GRID)}: the position is on a 0-${String(GRID)} grid over the latest screenshot (0,0 top-left, ${String(GRID)},${String(GRID)} bottom-right).` : undefined;
}

/** A position on the 0-1000 grid, as pixels of the real screen. */
export function gridToScreen(input: Readonly<Record<string, unknown>>, realWidth: number, realHeight: number): Record<string, unknown> {
  const out: Record<string, unknown> = { ...input };
  const axis = (key: string, real: number): void => {
    const v = input[key];
    if (typeof v === "number") out[key] = Math.round((Math.min(GRID, Math.max(0, v)) / GRID) * (real - 1));
  };
  axis("x", realWidth); axis("y", realHeight); axis("toX", realWidth); axis("toY", realHeight);
  return out;
}

/** The line that tells the agent how big the picture it was given is: a vision model cannot read the size off its pixels. */
export const screenshotCaption = (width: number, height: number, space: CoordinateSpace = "pixels"): string =>
  space === "grid"
    ? `Screenshot ${String(width)}x${String(height)} px. For desktop.mouse give x and y on a 0-1000 grid over this image: x=0 is the left edge, x=1000 the right edge, y=0 the top edge, y=1000 the bottom edge (the center is 500,500).`
    : `Screenshot ${String(width)}x${String(height)} px. For desktop.mouse give x (0-${String(width - 1)}, to the right) and y (0-${String(height - 1)}, down) as pixels of this image; the origin is its top-left corner.`;

/**
 * The env-agent reports a position outside the screen in real-screen pixels ("target (1560,480) is outside the 1280x720 screen"), a frame the agent never
 * saw. Say it in the frame of the screenshot it pointed at.
 */
export function inImageFrame(message: string, input: Readonly<Record<string, unknown>>, scale: number, space: CoordinateSpace = "pixels"): string {
  const m = /outside the (\d+)x(\d+) screen/.exec(message);
  if (m && space === "grid") return "The position is outside the screenshot. Use x and y from 0 to 1000.";
  if (!m || !(scale > 0) || scale === 1) return message;
  const w = Math.round(Number(m[1]) * scale);
  const h = Math.round(Number(m[2]) * scale);
  const at = typeof input["x"] === "number" && typeof input["y"] === "number" ? ` (${String(input["x"])},${String(input["y"])})` : "";
  return `The position${at} is outside the ${String(w)}x${String(h)} screenshot. Use x from 0 to ${String(w - 1)} and y from 0 to ${String(h - 1)}.`;
}

/** Actions that point at a place. A missing x/y used to become (0, 0): the click landed in the screen corner and still answered "ok". */
const NEEDS_POINT = new Set(["move", "click", "double_click", "right_click", "drag", "scroll"]);

/** Maps the agent-facing `desktop.mouse` input to the env-agent action plus the overlay activity for the live view. */
export function mouseAction(input: Readonly<Record<string, unknown>>): { action: DesktopInput; activity: InputActivity } | { error: string } {
  const named = typeof input["action"] === "string" ? input["action"] : "";
  if (NEEDS_POINT.has(named) && (typeof input["x"] !== "number" || typeof input["y"] !== "number")) {
    return { error: `${named} needs x and y: a position in the latest desktop.screenshot, in the scale its caption gives. Take a screenshot, pick the position, and call again.` };
  }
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

/**
 * `desktop.keyboard`: text types words, keys press named keys. A model that sends both (letters of its sentence in `keys` and the sentence in
 * `text`) wants the text typed; refusing it four times in a row did not teach a 4B model, so the text wins and the result says what was ignored.
 */
export function keyboardAction(input: Readonly<Record<string, unknown>>): { action: DesktopInput; activity: InputActivity; note: string } | { error: string } {
  const text = input["text"];
  const keys = input["keys"];
  if (typeof text === "string" && text.length > 0) {
    return {
      action: { action: "type", text },
      activity: { kind: "type", textMasked: `••• (${String(text.length)} characters)` },
      note: Array.isArray(keys) && keys.length > 0 ? " (keys was ignored: send text to type words, or keys to press named keys, one per call)" : "",
    };
  }
  if (Array.isArray(keys) && keys.length > 0) {
    // four or more one-character entries is a word spelled out letter by letter, not a chord (["ctrl","shift","t"] has named keys)
    const spelled = keys.length >= 4 && keys.every((k) => typeof k === "string" && (k.length === 1 || /^[^\w\s]+$/.test(k)));
    if (spelled) {
      const word = keys.join("");
      return { action: { action: "type", text: word }, activity: { kind: "type", textMasked: `••• (${String(word.length)} characters)` }, note: " (keys looked like typed letters, so they were typed as text; use text for words)" };
    }
    return { action: { action: "key", keys: keys.map(String) }, activity: { kind: "key", keys: keys.map(String) }, note: "" };
  }
  return { error: "keyboard needs text (to type words) or keys (named keys such as [\"ctrl\",\"l\"] or [\"Return\"])" };
}

export class DesktopAdapter implements ResourceAdapter {
  readonly type = "desktop" as const;
  readonly toolKeys = ["desktop.screenshot", "desktop.mouse", "desktop.keyboard"] as const;
  /** Scale of the last screenshot shown to the agent, per desktop resource: the frame its coordinates refer to. */
  private readonly shotScale = new Map<string, number>();
  /** Real screen size per desktop resource, from the last screenshot (image size divided by its scale). */
  private readonly screenSize = new Map<string, { width: number; height: number }>();
  /**
   * The 0-1000 grid is the default: on `g08` of the GUI baseline the 9B model went from 0/3 (pixels) to 3/3, and gemma4:e2b stayed 3/3 and got faster.
   * `NEXUS_DESKTOP_COORDS=pixels` brings back pixels of the screenshot. Read per call so a run can be repeated under both.
   */
  private space(): CoordinateSpace { return process.env["NEXUS_DESKTOP_COORDS"] === "pixels" ? "pixels" : "grid"; }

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
        const scale = typeof op.input["scale"] === "number" ? op.input["scale"] : 0.5;
        const shot = await this.shoot(t, scale, op.signal);
        this.shotScale.set(op.resource.id, scale);
        this.screenSize.set(op.resource.id, { width: Math.round(shot.width / scale), height: Math.round(shot.height / scale) });
        return {
          ok: true,
          content: [
            { type: "image", mediaType: shot.contentType, dataBase64: shot.data.toString("base64") },
            { type: "text", text: screenshotCaption(shot.width, shot.height, this.space()) },
          ],
          display: { width: shot.width, height: shot.height },
          truncated: false,
        };
      }
      let action: DesktopInput;
      let activity: InputActivity;
      let note = "";
      const scale0 = this.shotScale.get(op.resource.id) ?? 0.5;
      if (op.toolKey === "desktop.mouse") {
        const screen = this.screenSize.get(op.resource.id);
        const outside = this.space() === "grid" ? gridError(op.input) : undefined;
        if (outside) return fail("INVALID_INPUT", outside);
        const placed = this.space() === "grid" && screen ? gridToScreen(op.input, screen.width, screen.height) : toScreenSpace(op.input, this.shotScale.get(op.resource.id) ?? 1);
        const m = mouseAction(placed);
        if ("error" in m) return fail("INVALID_INPUT", m.error);
        ({ action, activity } = m);
      } else {
        const k = keyboardAction(op.input);
        if ("error" in k) return fail("INVALID_INPUT", k.error);
        ({ action, activity } = k);
        note = k.note;
      }
      const res = await callEnvAgent(t.url, t.token, "POST", "/desktop/input", action, timeout, op.signal);
      if (res.status !== 200) return fail("DESKTOP_COMMAND_FAILED", inImageFrame(agentMessage(res.body, res.status), op.input, this.shotScale.get(op.resource.id) ?? 1, this.space()), res.status >= 500);
      const done = `ok: ${activity.kind}${note}`;
      // No picture for what was typed (the text is a sensitive parameter and may be on screen), and none for an agent that may not see the screen.
      const after = op.mayShowScreen === true && action.action !== "type" ? await this.afterShot(t, op, scale0) : undefined;
      if (!after) return textResult(done, { activity }, [activity]);
      return { ok: true, content: [{ type: "text", text: `${done}. The screen after the action:` }, after.image, { type: "text", text: after.caption }], display: { activity }, truncated: false, inputActivity: [activity] };
    } catch (e) {
      return fail("RESOURCE_UNAVAILABLE", e instanceof Error ? e.message : "desktop call failed", true);
    }
  }

  /**
   * The screen right after a click or a key press, in the same frame as the last screenshot, so a model that cannot place a click exactly sees where it
   * landed and corrects it instead of declaring success. `NEXUS_DESKTOP_RESULT_SHOT=off` returns only the text. A failed capture never fails the action.
   */
  private async afterShot(t: { url: string; token: string }, op: AuthorizedOperation, scale: number): Promise<{ image: { type: "image"; mediaType: "image/webp" | "image/png"; dataBase64: string }; caption: string } | undefined> {
    if (process.env["NEXUS_DESKTOP_RESULT_SHOT"] === "off") return undefined;
    try {
      await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
      const shot = await this.shoot(t, scale, op.signal);
      this.shotScale.set(op.resource.id, scale);
      this.screenSize.set(op.resource.id, { width: Math.round(shot.width / scale), height: Math.round(shot.height / scale) });
      return { image: { type: "image", mediaType: shot.contentType, dataBase64: shot.data.toString("base64") }, caption: screenshotCaption(shot.width, shot.height, this.space()) };
    } catch {
      return undefined;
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
