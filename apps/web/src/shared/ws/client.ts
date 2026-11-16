import { ServerFrameSchema, type ClientFrame, type ServerFrame, type Topic } from "@nexus/contracts";

export type ConnectionState = "connecting" | "open" | "reconnecting" | "closed";

export const BACKOFF_MIN_MS = 500;
export const BACKOFF_MAX_MS = 10_000;

/** Exponential backoff 0.5 s → 10 s with full jitter (contracts/websocket-protocol.md rule 4). */
export function backoffDelay(attempt: number, random: () => number = Math.random): number {
  const ceiling = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** attempt);
  // jitter in [50%, 100%] of the ceiling keeps a floor so reconnects do not stampede at 0 ms
  return Math.round(ceiling * (0.5 + random() * 0.5));
}

export interface WsLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: (() => void) | null;
  onclose: ((ev: { code: number }) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: (() => void) | null;
}

export interface NexusWsOptions {
  readonly url: string;
  readonly createSocket?: (url: string) => WsLike;
  readonly random?: () => number;
  /** REST gap fill: events of `executionId` with seq > afterSeq. Used when a gap in `seq` is detected. */
  readonly fetchEventsAfter?: (executionId: string, afterSeq: number) => Promise<Array<Record<string, unknown> & { seq: number }>>;
  readonly onUnauthenticated?: () => void;
}

type EventHandler = (event: Record<string, unknown>, seq: number | undefined) => void;
interface Sub {
  handler: EventHandler;
  snapshotHandler?: ((snapshot: unknown) => void) | undefined;
  lastSeq: number;
}

const OPEN = 1;
const CLOSE_UNAUTHENTICATED = 4401;
const CLOSE_ORIGIN = 4403;

export class NexusWs {
  private socket: WsLike | undefined;
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  private nextId = 1;
  private readonly subs = new Map<Topic, Sub>();
  private readonly stateListeners = new Set<(s: ConnectionState) => void>();
  state: ConnectionState = "closed";

  constructor(private readonly opts: NexusWsOptions) {}

  connect(): void {
    this.stopped = false;
    this.open("connecting");
  }

  close(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.socket?.close(1000, "client closing");
    this.setState("closed");
  }

  onState(fn: (s: ConnectionState) => void): () => void {
    this.stateListeners.add(fn);
    fn(this.state);
    return () => this.stateListeners.delete(fn);
  }

  /** Subscribes to a topic; execution topics resume from the last seen `seq` after a reconnect. */
  subscribe(topic: Topic, handler: EventHandler, snapshotHandler?: (snapshot: unknown) => void): () => void {
    this.subs.set(topic, { handler, snapshotHandler, lastSeq: 0 });
    this.sendSubscribe(topic);
    return () => {
      this.subs.delete(topic);
      this.send({ op: "unsubscribe", id: this.id(), topic });
    };
  }

  lastSeq(topic: Topic): number {
    return this.subs.get(topic)?.lastSeq ?? 0;
  }

  private id(): string {
    return `c${String(this.nextId++)}`;
  }

  private send(frame: ClientFrame): void {
    if (this.socket?.readyState === OPEN) this.socket.send(JSON.stringify(frame));
  }

  private sendSubscribe(topic: Topic): void {
    const sub = this.subs.get(topic);
    if (!sub) return;
    this.send({ op: "subscribe", id: this.id(), topic, ...(topic.startsWith("execution:") && sub.lastSeq > 0 ? { afterSeq: sub.lastSeq } : {}) });
  }

  private setState(s: ConnectionState): void {
    if (this.state === s) return;
    this.state = s;
    for (const l of this.stateListeners) l(s);
  }

  private open(state: ConnectionState): void {
    this.setState(state);
    const create = this.opts.createSocket ?? ((u: string) => new WebSocket(u) as unknown as WsLike);
    const socket = create(this.opts.url);
    this.socket = socket;
    socket.onopen = () => {
      this.attempt = 0;
      this.setState("open");
      for (const topic of this.subs.keys()) this.sendSubscribe(topic);
    };
    socket.onmessage = (ev) => {
      this.handleMessage(String(ev.data));
    };
    socket.onclose = (ev) => {
      if (this.stopped) return;
      if (ev.code === CLOSE_UNAUTHENTICATED || ev.code === CLOSE_ORIGIN) {
        this.setState("closed");
        this.opts.onUnauthenticated?.();
        return;
      }
      this.scheduleReconnect();
    };
    socket.onerror = () => {
      /* onclose follows; reconnect is scheduled there */
    };
  }

  private scheduleReconnect(): void {
    this.setState("reconnecting");
    const delay = backoffDelay(this.attempt++, this.opts.random);
    this.timer = setTimeout(() => {
      if (!this.stopped) this.open("reconnecting");
    }, delay);
  }

  private handleMessage(raw: string): void {
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return;
    }
    const parsed = ServerFrameSchema.safeParse(json);
    if (!parsed.success) return;
    const frame: ServerFrame = parsed.data;
    switch (frame.op) {
      case "subscribed": {
        if (frame.snapshot !== undefined) this.subs.get(frame.topic)?.snapshotHandler?.(frame.snapshot);
        return;
      }
      case "event": {
        const sub = this.subs.get(frame.topic);
        if (!sub) return;
        if (frame.seq !== undefined) {
          if (frame.seq <= sub.lastSeq) return; // duplicate
          if (frame.seq > sub.lastSeq + 1 && sub.lastSeq > 0) void this.fillGap(frame.topic, sub, frame);
          else {
            sub.lastSeq = frame.seq;
            sub.handler(frame.event, frame.seq);
          }
          return;
        }
        sub.handler(frame.event, undefined);
        return;
      }
      default:
        return;
    }
  }

  /** Gap detected: fetch the missing range over REST, then deliver in order, then the event that revealed it. */
  private async fillGap(topic: Topic, sub: Sub, trigger: Extract<ServerFrame, { op: "event" }>): Promise<void> {
    const executionId = topic.slice("execution:".length);
    const triggerSeq = trigger.seq ?? 0;
    try {
      const missing = (await this.opts.fetchEventsAfter?.(executionId, sub.lastSeq)) ?? [];
      for (const e of missing.sort((a, b) => a.seq - b.seq)) {
        if (e.seq <= sub.lastSeq) continue;
        sub.lastSeq = e.seq;
        sub.handler(e, e.seq);
      }
    } catch {
      /* fall through: deliver what we have; the next reconnect backfills */
    }
    if (triggerSeq > sub.lastSeq) {
      sub.lastSeq = triggerSeq;
      sub.handler(trigger.event, triggerSeq);
    }
  }
}
