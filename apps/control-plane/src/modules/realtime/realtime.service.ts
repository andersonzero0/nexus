import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { HttpAdapterHost } from "@nestjs/core";
import { CLIENT_SILENCE_TIMEOUT_MS, SERVER_PING_INTERVAL_MS, SESSION_COOKIE, WS_CLOSE, type Topic } from "@nexus/contracts";
import { WebSocketServer } from "ws";
import { isOriginAllowed } from "../../common/origin-csrf.guard.js";
import { parseCookies } from "../../common/cookies.js";
import { CONFIG, type NexusConfig } from "../../infra/config/config.js";
import { AuthService } from "../auth/auth.service.js";
import { BackfillService } from "./backfill.service.js";
import { Connection, type SnapshotProvider } from "./connection.js";
import { TopicBus } from "./topic-bus.js";

export const WS_PATH = "/api/ws";
const SESSION_RECHECK_MS = 60_000;

/**
 * `GET /api/ws` (T054): upgrade with session cookie + Origin/Host allowlist, then a topic-multiplexed
 * protocol (contracts/websocket-protocol.md). Authentication failures complete the upgrade and close with
 * 4401/4403 so browsers receive a real close code.
 */
@Injectable()
export class RealtimeService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger("Realtime");
  readonly bus = new TopicBus();
  private readonly snapshots = new Map<string, SnapshotProvider>();
  private readonly connections = new Set<Connection>();
  private wss: WebSocketServer | undefined;
  private heartbeat: NodeJS.Timeout | undefined;
  private lastSessionCheck = Date.now();
  private readonly tokenOf = new WeakMap<Connection, string>();

  constructor(
    @Inject(HttpAdapterHost) private readonly adapterHost: HttpAdapterHost,
    @Inject(CONFIG) private readonly config: NexusConfig,
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(BackfillService) private readonly backfill: BackfillService,
  ) {}

  onApplicationBootstrap(): void {
    const server = this.adapterHost.httpAdapter.getHttpServer() as import("node:http").Server;
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
    server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname !== WS_PATH) return; // other upgrade handlers (stream proxy) may own other paths
      this.handleUpgrade(req, socket, head);
    });
    this.heartbeat = setInterval(() => { void this.tick(); }, Math.min(SERVER_PING_INTERVAL_MS, 5000));
    this.heartbeat.unref();
  }

  onApplicationShutdown(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    for (const c of [...this.connections]) c.close(WS_CLOSE.SERVER_RESTARTING, "server restarting");
    this.wss?.close();
  }

  /** Non-execution topics deliver `snapshot` on subscribe. */
  registerSnapshotProvider(topic: Exclude<Topic, `execution:${string}` | `conversation:${string}`>, provider: SnapshotProvider): void {
    this.snapshots.set(topic, provider);
  }

  /** Called by writers *after* the DB transaction commits. */
  publish(topic: Topic, event: Record<string, unknown>, seq?: number): void {
    this.bus.publish(topic, event, seq);
  }

  get connectionCount(): number {
    return this.connections.size;
  }

  private handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const wss = this.wss;
    if (!wss) {
      socket.destroy();
      return;
    }
    const originOk = isOriginAllowed(this.config, req.headers.host, req.headers.origin);
    void (async () => {
      const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
      const session = originOk ? await this.auth.validate(token).catch(() => null) : null;
      wss.handleUpgrade(req, socket, head, (ws) => {
        if (!originOk) {
          ws.close(WS_CLOSE.ORIGIN_REJECTED, "origin rejected");
          return;
        }
        if (!session) {
          ws.close(WS_CLOSE.UNAUTHENTICATED, "unauthenticated");
          return;
        }
        const conn = new Connection(ws, {
          bus: this.bus,
          backfill: this.backfill,
          snapshots: this.snapshots,
          onClose: (c) => { this.connections.delete(c); },
        });
        this.tokenOf.set(conn, token ?? "");
        this.connections.add(conn);
      });
    })();
  }

  /** 15 s server ping; close after 45 s of silence (4408); periodically re-validate the session. */
  private async tick(): Promise<void> {
    const now = Date.now();
    const recheck = now - this.lastSessionCheck >= SESSION_RECHECK_MS;
    if (recheck) this.lastSessionCheck = now;
    for (const c of [...this.connections]) {
      if (now - c.lastActivity > CLIENT_SILENCE_TIMEOUT_MS) {
        c.close(WS_CLOSE.HEARTBEAT_TIMEOUT, "heartbeat timeout");
        continue;
      }
      if (c.socket.readyState === c.socket.OPEN && now - c.lastPing >= SERVER_PING_INTERVAL_MS) {
        c.lastPing = now;
        c.socket.ping();
      }
    }
    if (recheck) {
      // Sessions can expire or be revoked while a socket is open: close with 4401 when that happens.
      await Promise.all(
        [...this.connections].map(async (c) => {
          const valid = await this.auth.validate(this.tokenOf.get(c)).catch(() => null);
          if (!valid) c.close(WS_CLOSE.UNAUTHENTICATED, "session expired");
        }),
      );
      this.logger.debug(`ws connections: ${String(this.connections.size)}`);
    }
  }
}
