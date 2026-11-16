import WebSocket from "ws";

/** WebSocket test client: records frames and lets tests await a matching one. */
export class TestWsClient {
  readonly frames: Array<Record<string, unknown>> = [];
  closed: { code: number; reason: string } | undefined;
  private waiters: Array<{ pred: (f: Record<string, unknown>) => boolean; resolve: (f: Record<string, unknown>) => void }> = [];
  private readonly socket: WebSocket;
  readonly opened: Promise<void>;

  constructor(url: string, headers: Record<string, string> = {}) {
    this.socket = new WebSocket(url, { headers });
    this.opened = new Promise((resolve, reject) => {
      this.socket.once("open", () => { resolve(); });
      this.socket.once("error", reject);
      this.socket.once("unexpected-response", (_req, res) => { reject(new Error(`unexpected response ${String(res.statusCode)}`)); });
    });
    this.opened.catch(() => undefined);
    this.socket.on("message", (data) => {
      const frame = JSON.parse((data as Buffer).toString()) as Record<string, unknown>;
      this.frames.push(frame);
      this.waiters = this.waiters.filter((w) => {
        if (w.pred(frame)) { w.resolve(frame); return false; }
        return true;
      });
    });
    this.socket.on("close", (code, reason) => { this.closed = { code, reason: reason.toString() }; });
  }

  send(frame: unknown): void {
    this.socket.send(JSON.stringify(frame));
  }

  waitFor(pred: (f: Record<string, unknown>) => boolean, timeoutMs = 5000): Promise<Record<string, unknown>> {
    const existing = this.frames.find(pred);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { reject(new Error("timed out waiting for WS frame")); }, timeoutMs);
      this.waiters.push({ pred, resolve: (f) => { clearTimeout(t); resolve(f); } });
    });
  }

  waitForClose(timeoutMs = 5000): Promise<{ code: number; reason: string }> {
    if (this.closed) return Promise.resolve(this.closed);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { reject(new Error("timed out waiting for WS close")); }, timeoutMs);
      this.socket.once("close", (code, reason) => { clearTimeout(t); resolve({ code, reason: reason.toString() }); });
    });
  }

  close(): void {
    this.socket.close();
  }
}
