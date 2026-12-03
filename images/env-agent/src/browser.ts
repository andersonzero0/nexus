import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { request as httpRequest } from "node:http";
import { connect, type Socket } from "node:net";
import type { IncomingMessage } from "node:http";
import { BROWSER_PROXY_PORT } from "@nexus/contracts";
import type { EnvAgentConfig } from "./config.js";
import { HttpError } from "./errors.js";

export type ChromiumStatus = "running" | "starting" | "down";

const STARTUP_GRACE_MS = 30_000;

/** Headers that must not reach Chromium: the agent's own credential, the original Host, and Origin (Chromium rejects foreign origins). */
const STRIPPED_UPGRADE_HEADERS = new Set(["host", "authorization", "origin"]);

export class BrowserControl {
  private startedAt: number | undefined;
  private starting: Promise<ChromiumStatus> | undefined;

  constructor(
    private readonly cfg: EnvAgentConfig,
    private readonly now: () => number = Date.now,
    private readonly launch: (cfg: EnvAgentConfig) => void = launchChromium,
  ) {}

  /** `GET /json/version` on the loopback CDP port; returns the browser WebSocket path when Chromium answers. */
  async browserWebSocketPath(): Promise<string | undefined> {
    return new Promise((resolve) => {
      const req = httpRequest({ host: this.cfg.cdpHost, port: this.cfg.cdpPort, path: "/json/version", method: "GET", timeout: 1500 }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { webSocketDebuggerUrl?: unknown };
            resolve(typeof body.webSocketDebuggerUrl === "string" ? new URL(body.webSocketDebuggerUrl).pathname : undefined);
          } catch {
            resolve(undefined);
          }
        });
        res.on("error", () => {
          resolve(undefined);
        });
      });
      req.on("timeout", () => {
        req.destroy();
      });
      req.on("error", () => {
        resolve(undefined);
      });
      req.end();
    });
  }

  async status(): Promise<ChromiumStatus> {
    if ((await this.browserWebSocketPath()) !== undefined) return "running";
    return this.startedAt !== undefined && this.now() - this.startedAt < STARTUP_GRACE_MS ? "starting" : "down";
  }

  private async waitUntilUp(timeoutMs: number): Promise<ChromiumStatus> {
    for (let waited = 0; waited < timeoutMs; waited += 250) {
      if ((await this.browserWebSocketPath()) !== undefined) return "running";
      await new Promise((r) => setTimeout(r, 250));
    }
    return this.status();
  }

  /**
   * Starts Chromium on the display if it is not running. Idempotent: concurrent calls share one launch and one wait,
   * and a call made while a previous launch is still coming up waits for it instead of launching again.
   */
  async ensure(): Promise<ChromiumStatus> {
    if (this.starting) return this.starting;
    const current = await this.status();
    if (current === "running") return current;
    this.starting = (async () => {
      try {
        if (current === "down") {
          this.launch(this.cfg);
          this.startedAt = this.now();
        }
        return await this.waitUntilUp(5_000);
      } finally {
        this.starting = undefined;
      }
    })();
    return this.starting;
  }

  /**
   * Pipes an already-authenticated WebSocket upgrade straight through to Chromium's browser endpoint. The handshake and
   * every frame pass byte-for-byte; nothing here parses WebSocket frames.
   */
  async proxyUpgrade(req: IncomingMessage, client: Socket, head: Buffer): Promise<void> {
    const path = await this.browserWebSocketPath();
    if (path === undefined) throw new HttpError(503, "BROWSER_DOWN", "Chromium is not running; call POST /browser/ensure");
    const upstream = connect({ host: this.cfg.cdpHost, port: this.cfg.cdpPort });
    const close = (): void => {
      client.destroy();
      upstream.destroy();
    };
    upstream.on("error", close);
    client.on("error", close);
    upstream.on("close", close);
    client.on("close", close);
    upstream.on("connect", () => {
      const lines = [`GET ${path} HTTP/1.1`, `Host: ${this.cfg.cdpHost}:${String(this.cfg.cdpPort)}`];
      for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i] ?? "";
        if (!STRIPPED_UPGRADE_HEADERS.has(name.toLowerCase())) lines.push(`${name}: ${req.rawHeaders[i + 1] ?? ""}`);
      }
      upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head.length > 0) upstream.write(head);
      client.pipe(upstream);
      upstream.pipe(client);
    });
  }
}

/**
 * The profile lives on the persistent home volume, so after the container is replaced (or killed) it still holds a
 * lock naming the old container's hostname and pid. Chromium then refuses to open it ("profile in use by another
 * computer") and waits on a dialog nobody can see, so the CDP port never comes up. We only get here when nothing answers
 * on the CDP port and this agent is the only thing that launches Chromium, so the lock cannot belong to a live browser.
 */
export function clearStaleProfileLock(userDataDir: string): void {
  for (const name of ["SingletonLock", "SingletonSocket", "SingletonCookie"]) rmSync(join(userDataDir, name), { force: true });
}

function launchChromium(cfg: EnvAgentConfig): void {
  clearStaleProfileLock(cfg.userDataDir);
  const child = spawn(
    cfg.chromiumPath,
    [
      `--remote-debugging-address=${cfg.cdpHost}`,
      `--remote-debugging-port=${String(cfg.cdpPort)}`,
      `--user-data-dir=${cfg.userDataDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      // no "Restore pages?" bubble over the address bar after a container that was replaced or killed
      "--hide-crash-restore-bubble",
      "--noerrdialogs",
      // Every request goes through the filtering proxy, loopback included (`<-loopback>` removes Chromium's implicit bypass).
      `--proxy-server=http://127.0.0.1:${String(BROWSER_PROXY_PORT)}`,
      "--proxy-bypass-list=<-loopback>",
      ...cfg.chromiumFlags,
      "about:blank",
    ],
    { env: { ...process.env, DISPLAY: cfg.display }, detached: true, stdio: "ignore" },
  );
  child.on("error", () => undefined);
  child.unref();
}
