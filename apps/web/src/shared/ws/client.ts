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
  /** Spec 003: the same REST gap fill for `conversation:<id>` topics (`GET /conversations/:id/events`). */
  readonly fetchConversationEventsAfter?: (conversationId: string, afterSeq: number) => Promise<Array<Record<string, unknown> & { seq: number }>>;
  readonly onUnauthenticated?: () => void;
}

type EventHandler = (event: Record<string, unknown>, seq: number | undefined) => void;
type SnapshotHandler = (snapshot: unknown) => void;
interface Listener {
  handler: EventHandler;
  snapshotHandler: SnapshotHandler | undefined;
}
/**
 * One entry per topic, shared by every handler of that topic: one `subscribe` frame goes out, `unsubscribe` only when the
 * last handler leaves, and `seq` de-duplication / gap fill / the cached snapshot belong to the topic, not to a handler.
 */
interface Sub {
  readonly listeners: Set<Listener>;
  lastSeq: number;
  snapshot: { value: unknown } | undefined;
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

  /**
   * Subscribes to a topic; any number of handlers may share it. Execution topics resume from the last seen `seq` after a
   * reconnect. A handler that joins late receives the cached snapshot of the topic. Returns an idempotent unsubscribe.
   */
  subscribe(topic: Topic, handler: EventHandler, snapshotHandler?: SnapshotHandler, options: { readonly afterSeq?: number } = {}): () => void {
    const listener: Listener = { handler, snapshotHandler };
    let sub = this.subs.get(topic);
    const first = sub === undefined;
    if (!sub) {
      // `afterSeq` seeds the topic: a conversation view starts from the `lastSeq` of the detail it already fetched (spec 003).
      sub = { listeners: new Set(), lastSeq: options.afterSeq ?? 0, snapshot: undefined };
      this.subs.set(topic, sub);
    }
    sub.listeners.add(listener);
    if (first) this.sendSubscribe(topic);
    else if (sub.snapshot && snapshotHandler) snapshotHandler(sub.snapshot.value);
    return () => {
      const current = this.subs.get(topic);
      if (!current?.listeners.delete(listener)) return;
      if (current.listeners.size > 0) return;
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
    const replays = topic.startsWith("execution:") || topic.startsWith("conversation:");
    this.send({ op: "subscribe", id: this.id(), topic, ...(replays && sub.lastSeq > 0 ? { afterSeq: sub.lastSeq } : {}) });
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
        const sub = this.subs.get(frame.topic);
        if (sub && frame.snapshot !== undefined) {
          sub.snapshot = { value: frame.snapshot };
          for (const l of [...sub.listeners]) l.snapshotHandler?.(frame.snapshot);
        }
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
            this.deliver(sub, frame.event, frame.seq);
          }
          return;
        }
        this.deliver(sub, frame.event, undefined);
        return;
      }
      default:
        return;
    }
  }

  /** Gap detected: fetch the missing range over REST, then deliver in order, then the event that revealed it. */
  private async fillGap(topic: Topic, sub: Sub, trigger: Extract<ServerFrame, { op: "event" }>): Promise<void> {
    const triggerSeq = trigger.seq ?? 0;
    try {
      const missing = topic.startsWith("conversation:")
        ? ((await this.opts.fetchConversationEventsAfter?.(topic.slice("conversation:".length), sub.lastSeq)) ?? [])
        : ((await this.opts.fetchEventsAfter?.(topic.slice("execution:".length), sub.lastSeq)) ?? []);
      for (const e of missing.sort((a, b) => a.seq - b.seq)) {
        if (e.seq <= sub.lastSeq) continue;
        sub.lastSeq = e.seq;
        this.deliver(sub, e, e.seq);
      }
    } catch {
      /* fall through: deliver what we have; the next reconnect backfills */
    }
    if (triggerSeq > sub.lastSeq) {
      sub.lastSeq = triggerSeq;
      this.deliver(sub, trigger.event, triggerSeq);
    }
  }

  /** Every handler sees every event; one throwing handler never starves the others. */
  private deliver(sub: Sub, event: Record<string, unknown>, seq: number | undefined): void {
    for (const l of [...sub.listeners]) {
      try {
        l.handler(event, seq);
      } catch (err) {
        console.error("ws handler failed", err);
      }
    }
  }
}
