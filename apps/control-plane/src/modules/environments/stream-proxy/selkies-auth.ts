import { request } from "node:http";
import { randomBytes } from "node:crypto";
import { STREAM_BASIC_AUTH_USER } from "@nexus/contracts";

export interface SelkiesTarget {
  readonly environmentId: string;
  readonly streamUrl: string;
  readonly password: string;
  readonly masterToken: string;
  /** Changes whenever the container was (re)started; Selkies forgets its token table then. */
  readonly generation: string;
}

interface State {
  generation: string;
  viewer: string;
  controller: string | undefined;
}

export const basicAuth = (password: string): string => `Basic ${Buffer.from(`${STREAM_BASIC_AUTH_USER}:${password}`).toString("base64")}`;

/**
 * Per-environment Selkies session tokens (ADR-0006 §3). The table is a full replacement, so every change re-posts the
 * whole table: one viewer token for the lifetime of the container, plus a controller token only while the user has
 * control. Tokens never reach the browser; the proxy picks one by path.
 */
export class SelkiesAuth {
  private readonly states = new Map<string, State>();
  private readonly pending = new Map<string, Promise<void>>();

  /** Provisions on first use or after a container restart; returns the token for the mode. */
  async tokenFor(target: SelkiesTarget, mode: "view" | "control"): Promise<string> {
    await this.serialized(target.environmentId, async () => {
      let st = this.states.get(target.environmentId);
      if (!st || st.generation !== target.generation) {
        st = { generation: target.generation, viewer: `viewer-${randomBytes(18).toString("base64url")}`, controller: undefined };
        this.states.set(target.environmentId, st);
        await this.post(target, st);
      }
      if (mode === "control" && !st.controller) {
        st.controller = `control-${randomBytes(18).toString("base64url")}`;
        await this.post(target, st);
      }
    });
    const st = this.states.get(target.environmentId);
    const token = mode === "control" ? st?.controller : st?.viewer;
    if (!token) throw new Error("stream token unavailable");
    return token;
  }

  /** Revokes the controller token (Selkies reconciles live clients). Best effort: the env may be gone. */
  async revokeControl(target: SelkiesTarget): Promise<void> {
    await this.serialized(target.environmentId, async () => {
      const st = this.states.get(target.environmentId);
      if (!st?.controller) return;
      st.controller = undefined;
      await this.post(target, st).catch(() => undefined);
    });
  }

  forget(environmentId: string): void {
    this.states.delete(environmentId);
  }

  private serialized(id: string, fn: () => Promise<void>): Promise<void> {
    const prev = this.pending.get(id) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    this.pending.set(id, next);
    return next.finally(() => { if (this.pending.get(id) === next) this.pending.delete(id); });
  }

  private post(target: SelkiesTarget, st: State): Promise<void> {
    const body = JSON.stringify({ [st.viewer]: { role: "viewer" }, ...(st.controller ? { [st.controller]: { role: "controller" } } : {}) });
    const url = new URL("/api/tokens", target.streamUrl);
    return new Promise((resolve, reject) => {
      const req = request(
        { host: url.hostname, port: url.port, path: url.pathname, method: "POST", timeout: 10_000, headers: { authorization: basicAuth(target.password), "selkies-authorization": `Bearer ${target.masterToken}`, "content-type": "application/json", "content-length": Buffer.byteLength(body) } },
        (res) => {
          res.resume();
          res.on("end", () => {
            if ((res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300) resolve();
            else reject(new Error(`stream endpoint refused the token table (${String(res.statusCode)})`));
          });
        },
      );
      req.on("timeout", () => { req.destroy(new Error("stream endpoint did not answer")); });
      req.on("error", reject);
      req.end(body);
    });
  }
}
