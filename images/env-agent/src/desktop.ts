import { DesktopInputSchema, MAX_INPUT_ACTIONS_PER_SECOND, ScreenshotRequestSchema, type DesktopInputParsed, type Resolution } from "@nexus/contracts";
import type { EnvAgentConfig } from "./config.js";
import { HttpError } from "./errors.js";
import type { CommandRunner } from "./exec.js";

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** Sliding-window limiter: at most `limit` acquisitions in any `windowMs`. */
export class RateLimiter {
  private readonly stamps: number[] = [];
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number,
  ) {}
  /** Returns 0 when allowed (and records it), otherwise the milliseconds until a slot frees up. */
  tryAcquire(): number {
    const t = this.now();
    while (this.stamps.length > 0 && t - (this.stamps[0] ?? t) >= this.windowMs) this.stamps.shift();
    if (this.stamps.length >= this.limit) return Math.max(1, this.windowMs - (t - (this.stamps[0] ?? t)));
    this.stamps.push(t);
    return 0;
  }
}

const BUTTON = { left: "1", middle: "2", right: "3" } as const;

function assertInBounds(p: Point, screen: Resolution, what: string): void {
  if (p.x < 0 || p.y < 0 || p.x >= screen.width || p.y >= screen.height) {
    throw new HttpError(400, "OUT_OF_BOUNDS", `${what} (${String(p.x)},${String(p.y)}) is outside the ${String(screen.width)}x${String(screen.height)} screen`);
  }
}

/**
 * Translates one validated action into the xdotool invocations that perform it (argv arrays, never a shell string).
 * Pure so every mapping is unit-testable without an X server. Coordinates must already be bounds-checked.
 *
 * - `key.keys` is ONE chord: all keys pressed together in order (`["ctrl","l"]` → `ctrl+l`). Sequences = several calls.
 * - `scroll`: positive `dy` scrolls down, positive `dx` scrolls right; each unit is one wheel click.
 */
export function buildXdotoolCommands(a: DesktopInputParsed): string[][] {
  switch (a.action) {
    case "move":
      return [["mousemove", String(a.x), String(a.y)]];
    case "click":
      return [["mousemove", String(a.x), String(a.y)], ["click", "--repeat", String(a.count), "--delay", "80", BUTTON[a.button]]];
    case "drag":
      return [
        ["mousemove", String(a.from.x), String(a.from.y)],
        ["mousedown", "1"],
        ["mousemove", String(a.to.x), String(a.to.y)],
        ["mouseup", "1"],
      ];
    case "scroll": {
      const cmds: string[][] = [["mousemove", String(a.x), String(a.y)]];
      if (a.dy !== 0) cmds.push(["click", "--repeat", String(Math.abs(a.dy)), "--delay", "10", a.dy > 0 ? "5" : "4"]);
      if (a.dx !== 0) cmds.push(["click", "--repeat", String(Math.abs(a.dx)), "--delay", "10", a.dx > 0 ? "7" : "6"]);
      return cmds;
    }
    case "key":
      return [["key", "--clearmodifiers", "--", a.keys.join("+")]];
    case "type":
      return [["type", "--clearmodifiers", "--delay", String(a.delayMs ?? 12), "--", a.text]];
  }
}

export interface ScreenshotResult {
  readonly data: Buffer;
  readonly contentType: "image/webp" | "image/png";
  /** Size of the returned image (after `scale`). */
  readonly width: number;
  readonly height: number;
  /** Real screen size: coordinates for `/desktop/input` are in these pixels. */
  readonly screen: Resolution;
}

export class Desktop {
  private readonly limiter: RateLimiter;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly cfg: Pick<EnvAgentConfig, "display">,
    private readonly run: CommandRunner,
    now: () => number = Date.now,
  ) {
    this.limiter = new RateLimiter(MAX_INPUT_ACTIONS_PER_SECOND, 1000, now);
  }

  /** Serializes X interactions so concurrent callers cannot interleave half-finished gestures. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async xdotool(args: readonly string[], timeoutMs = 15_000): Promise<string> {
    const r = await this.run("xdotool", args, { timeoutMs }).catch((e: unknown) => {
      throw new HttpError(502, "DESKTOP_COMMAND_FAILED", `xdotool unavailable: ${e instanceof Error ? e.message : "unknown error"}`);
    });
    if (r.code !== 0) throw new HttpError(502, "DESKTOP_COMMAND_FAILED", `xdotool ${args[0] ?? ""} failed: ${r.stderr.trim().slice(0, 300)}`);
    return r.stdout.toString("utf8");
  }

  async geometry(): Promise<Resolution> {
    const m = /^(\d+)\s+(\d+)/.exec((await this.xdotool(["getdisplaygeometry"], 5_000)).trim());
    if (!m) throw new HttpError(502, "DESKTOP_COMMAND_FAILED", "could not read the display geometry");
    return { width: Number(m[1]), height: Number(m[2]) };
  }

  async cursor(): Promise<Point> {
    const out = await this.xdotool(["getmouselocation", "--shell"], 5_000);
    const x = /^X=(-?\d+)$/m.exec(out)?.[1];
    const y = /^Y=(-?\d+)$/m.exec(out)?.[1];
    if (x === undefined || y === undefined) throw new HttpError(502, "DESKTOP_COMMAND_FAILED", "could not read the cursor position");
    return { x: Number(x), y: Number(y) };
  }

  async screenshot(raw: unknown): Promise<ScreenshotResult> {
    const req = ScreenshotRequestSchema.parse(raw ?? {});
    const screen = await this.geometry();
    const grab = await this.run("import", ["-display", this.cfg.display, "-window", "root", "png:-"], { timeoutMs: 20_000 }).catch((e: unknown) => {
      throw new HttpError(502, "SCREENSHOT_FAILED", `screen capture unavailable: ${e instanceof Error ? e.message : "unknown error"}`);
    });
    if (grab.code !== 0 || grab.stdout.length === 0) throw new HttpError(502, "SCREENSHOT_FAILED", `screen capture failed: ${grab.stderr.trim().slice(0, 300)}`);
    const width = Math.max(1, Math.round(screen.width * req.scale));
    const height = Math.max(1, Math.round(screen.height * req.scale));
    if (req.format === "png" && req.scale === 1) return { data: grab.stdout, contentType: "image/png", width, height, screen };
    const args = ["png:-", ...(req.scale === 1 ? [] : ["-resize", `${String(width)}x${String(height)}!`]), `${req.format}:-`];
    const conv = await this.run("convert", args, { input: grab.stdout, timeoutMs: 20_000 }).catch((e: unknown) => {
      throw new HttpError(502, "SCREENSHOT_FAILED", `image conversion unavailable: ${e instanceof Error ? e.message : "unknown error"}`);
    });
    if (conv.code !== 0 || conv.stdout.length === 0) throw new HttpError(502, "SCREENSHOT_FAILED", `image conversion failed: ${conv.stderr.trim().slice(0, 300)}`);
    return { data: conv.stdout, contentType: req.format === "webp" ? "image/webp" : "image/png", width, height, screen };
  }

  async input(raw: unknown): Promise<{ ok: true; cursor: Point }> {
    const action = DesktopInputSchema.parse(raw);
    const wait = this.limiter.tryAcquire();
    if (wait > 0) {
      throw new HttpError(429, "RATE_LIMITED", `at most ${String(MAX_INPUT_ACTIONS_PER_SECOND)} input actions per second`, { "retry-after": String(Math.max(1, Math.ceil(wait / 1000))) });
    }
    return this.exclusive(async () => {
      const screen = await this.geometry();
      switch (action.action) {
        case "move":
        case "click":
        case "scroll":
          assertInBounds(action, screen, "target");
          break;
        case "drag":
          assertInBounds(action.from, screen, "drag start");
          assertInBounds(action.to, screen, "drag end");
          break;
        case "key":
        case "type":
          break;
      }
      const typingMs = action.action === "type" ? action.text.length * ((action.delayMs ?? 12) + 8) : 0;
      for (const cmd of buildXdotoolCommands(action)) await this.xdotool(cmd, 15_000 + typingMs);
      return { ok: true as const, cursor: await this.cursor() };
    });
  }
}
