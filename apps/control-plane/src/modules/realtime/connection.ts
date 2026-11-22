import {
  ClientFrameSchema,
  MAX_SUBSCRIPTIONS,
  WS_CLOSE,
  conversationIdOf,
  executionIdOf,
  isConversationTopic,
  isExecutionTopic,
  type ServerFrame,
  type Topic,
} from "@nexus/contracts";
import type { WebSocket } from "ws";
import type { BackfillService } from "./backfill.service.js";
import type { BusSubscriber, TopicBus } from "./topic-bus.js";

export type SnapshotProvider = () => unknown;

interface SubState {
  /** `buffering` while backfill runs: live events are held and de-duplicated by seq. */
  mode: "buffering" | "live";
  buffer: Array<{ event: Record<string, unknown>; seq: number | undefined }>;
  lastSeq: number;
}

export interface ConnectionDeps {
  readonly bus: TopicBus;
  readonly backfill: BackfillService;
  readonly snapshots: Map<string, SnapshotProvider>;
  readonly onClose: (c: Connection) => void;
}

/** One authenticated WebSocket: topic subscriptions, backfill, heartbeat. */
export class Connection implements BusSubscriber {
  private readonly subs = new Map<Topic, SubState>();
  lastActivity = Date.now();
  lastPing = 0;
  private closed = false;

  constructor(
    readonly socket: WebSocket,
    private readonly deps: ConnectionDeps,
  ) {
    socket.on("message", (data, isBinary) => {
      this.lastActivity = Date.now();
      void this.onMessage(data, isBinary);
    });
    socket.on("pong", () => {
      this.lastActivity = Date.now();
    });
    socket.on("close", () => {
      this.cleanup();
    });
    socket.on("error", () => {
      this.cleanup();
    });
  }

  send(frame: ServerFrame): void {
    if (this.socket.readyState === this.socket.OPEN) this.socket.send(JSON.stringify(frame));
  }

  close(code: number, reason: string): void {
    this.cleanup();
    if (this.socket.readyState === this.socket.OPEN || this.socket.readyState === this.socket.CONNECTING) this.socket.close(code, reason);
  }

  /** BusSubscriber: live delivery. */
  deliver(topic: Topic, event: Record<string, unknown>, seq: number | undefined): void {
    const state = this.subs.get(topic);
    if (!state) return;
    if (state.mode === "buffering") {
      state.buffer.push({ event, seq });
      return;
    }
    this.sendLive(topic, state, event, seq);
  }

  private sendLive(topic: Topic, state: SubState, event: Record<string, unknown>, seq: number | undefined): void {
    if (seq !== undefined) {
      if (seq <= state.lastSeq) return; // de-duplicate by seq
      state.lastSeq = seq;
    }
    this.send({ op: "event", topic, ...(seq !== undefined ? { seq } : {}), event });
  }

  private async onMessage(data: unknown, isBinary: boolean): Promise<void> {
    if (isBinary) {
      this.send({ op: "error", code: "INVALID_FRAME", message: "Binary frames are not supported" });
      return;
    }
    let json: unknown;
    try {
      json = JSON.parse(String(data));
    } catch {
      this.send({ op: "error", code: "INVALID_FRAME", message: "Frame is not valid JSON" });
      return;
    }
    const parsed = ClientFrameSchema.safeParse(json);
    if (!parsed.success) {
      const id = typeof (json as { id?: unknown } | null)?.id === "string" ? (json as { id: string }).id : undefined;
      this.send({ op: "error", ...(id ? { id } : {}), code: "INVALID_FRAME", message: parsed.error.issues[0]?.message ?? "Invalid frame" });
      return;
    }
    const frame = parsed.data;
    switch (frame.op) {
      case "ping":
        this.send({ op: "pong", id: frame.id });
        return;
      case "unsubscribe":
        this.unsubscribe(frame.topic);
        return;
      case "subscribe":
        await this.subscribe(frame.id, frame.topic, frame.afterSeq);
    }
  }

  private async subscribe(id: string, topic: Topic, afterSeq: number | undefined): Promise<void> {
    if (this.subs.has(topic)) {
      this.send({ op: "error", id, code: "ALREADY_SUBSCRIBED", message: `Already subscribed to ${topic}` });
      return;
    }
    if (this.subs.size >= MAX_SUBSCRIPTIONS) {
      this.close(WS_CLOSE.TOO_MANY_SUBSCRIPTIONS, "too many subscriptions");
      return;
    }
    if (!isExecutionTopic(topic) && !isConversationTopic(topic)) {
      this.subs.set(topic, { mode: "live", buffer: [], lastSeq: 0 });
      this.deps.bus.subscribe(topic, this);
      const provider = this.deps.snapshots.get(topic);
      let snapshot: unknown;
      try {
        snapshot = provider ? await provider() : undefined;
      } catch {
        this.send({ op: "error", id, code: "SNAPSHOT_FAILED", message: `Could not build snapshot for ${topic}` });
        return;
      }
      this.send({ op: "subscribed", id, topic, ...(snapshot !== undefined ? { snapshot } : {}) });
      return;
    }

    // Spec 003: a conversation that does not exist (or is not the owner's) answers NOT_FOUND, like any other missing object.
    if (isConversationTopic(topic) && !(await this.deps.backfill.conversationExists(conversationIdOf(topic)).catch(() => false))) {
      this.send({ op: "error", id, code: "NOT_FOUND", message: "Conversation not found" });
      return;
    }
    // Execution / conversation topic: register for live events first (buffered), then backfill, then flush.
    const state: SubState = { mode: "buffering", buffer: [], lastSeq: afterSeq ?? 0 };
    this.subs.set(topic, state);
    this.deps.bus.subscribe(topic, this);
    this.send({ op: "subscribed", id, topic });
    try {
      const { events, lastSeq } = isConversationTopic(topic)
        ? await this.deps.backfill.backfillConversation(conversationIdOf(topic), afterSeq ?? 0)
        : await this.deps.backfill.backfill(executionIdOf(topic), afterSeq ?? 0);
      if (!this.subs.has(topic)) return; // unsubscribed meanwhile
      for (const e of events) {
        state.lastSeq = e.seq;
        this.send({ op: "event", topic, seq: e.seq, event: e });
      }
      this.send({ op: "backfill_complete", topic, lastSeq });
      state.mode = "live";
      for (const b of state.buffer.splice(0)) this.sendLive(topic, state, b.event, b.seq);
    } catch {
      this.unsubscribe(topic);
      this.send({ op: "error", id, code: "BACKFILL_FAILED", message: `Backfill failed for ${topic}` });
    }
  }

  private unsubscribe(topic: Topic): void {
    if (!this.subs.delete(topic)) return;
    this.deps.bus.unsubscribe(topic, this);
  }

  private cleanup(): void {
    if (this.closed) return;
    this.closed = true;
    for (const topic of this.subs.keys()) this.deps.bus.unsubscribe(topic, this);
    this.subs.clear();
    this.deps.onClose(this);
  }
}
