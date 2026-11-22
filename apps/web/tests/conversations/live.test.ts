import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { conversationKeys } from "../../src/features/conversations/api";
import { applyConversationEvent, applyTurnEvent } from "../../src/features/conversations/use-conversation-live";
import { NexusWs, type WsLike } from "../../src/shared/ws/client";

const U = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const cev = (seq: number): Record<string, unknown> => ({ id: U(seq), conversationId: U(1), seq, at: "2026-01-01T10:00:00.000Z", actor: "platform", type: "turn.started", payload: { turnId: U(2), turnNumber: 1, kind: "reply" } });
const xev = (seq: number): Record<string, unknown> => ({ id: U(50 + seq), executionId: U(2), seq, at: "2026-01-01T10:00:00.000Z", actor: "agent", type: "agent.message", payload: { text: `m${String(seq)}` } });

class FakeSocket implements WsLike {
  readyState = 1;
  sent: Array<Record<string, unknown>> = [];
  onopen: (() => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  send(data: string): void { this.sent.push(JSON.parse(data) as Record<string, unknown>); }
  close(): void { this.readyState = 3; }
  push(frame: unknown): void { this.onmessage?.({ data: JSON.stringify(frame) }); }
}

describe("live conversation caches (FR-032)", () => {
  it("merges conversation events by seq and ignores malformed ones", () => {
    const qc = new QueryClient();
    expect(applyConversationEvent(qc, U(1), cev(2))?.seq).toBe(2);
    applyConversationEvent(qc, U(1), cev(1));
    applyConversationEvent(qc, U(1), cev(2)); // duplicate
    expect(applyConversationEvent(qc, U(1), { nope: true })).toBeUndefined();
    expect((qc.getQueryData<Array<{ seq: number }>>(conversationKeys.events(U(1))) ?? []).map((e) => e.seq)).toEqual([1, 2]);
  });
  it("merges a turn's execution events by seq", () => {
    const qc = new QueryClient();
    for (const s of [3, 1, 2, 2]) applyTurnEvent(qc, U(2), xev(s));
    expect((qc.getQueryData<Array<{ seq: number }>>(conversationKeys.live(U(2))) ?? []).map((e) => e.seq)).toEqual([1, 2, 3]);
  });

  it("resubscribes both topics from the last seen seq after a reconnect and loses nothing", () => {
    const sockets: FakeSocket[] = [];
    const ws = new NexusWs({ url: "ws://x", createSocket: () => { const s = new FakeSocket(); sockets.push(s); return s; }, random: () => 0 });
    ws.connect();
    const first = sockets[0] as FakeSocket;
    first.onopen?.();
    const seen: number[] = [];
    // a conversation view starting from the detail's lastSeq, and the active turn from its lastSeq
    ws.subscribe(`conversation:${U(1)}`, (_e, seq) => { if (seq !== undefined) seen.push(seq); }, undefined, { afterSeq: 5 });
    ws.subscribe(`execution:${U(2)}`, () => undefined, undefined, { afterSeq: 9 });
    expect(first.sent.filter((f) => f["op"] === "subscribe")).toEqual([
      expect.objectContaining({ topic: `conversation:${U(1)}`, afterSeq: 5 }),
      expect.objectContaining({ topic: `execution:${U(2)}`, afterSeq: 9 }),
    ]);
    first.push({ op: "event", topic: `conversation:${U(1)}`, seq: 6, event: cev(6) });
    first.push({ op: "event", topic: `conversation:${U(1)}`, seq: 6, event: cev(6) }); // duplicate
    first.push({ op: "event", topic: `conversation:${U(1)}`, seq: 7, event: cev(7) });
    // the connection drops; the new one asks for everything after what was seen
    first.onclose?.({ code: 1006 });
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        const second = sockets[1] as FakeSocket;
        second.onopen?.();
        expect(second.sent.filter((f) => f["op"] === "subscribe")).toEqual([
          expect.objectContaining({ topic: `conversation:${U(1)}`, afterSeq: 7 }),
          expect.objectContaining({ topic: `execution:${U(2)}`, afterSeq: 9 }),
        ]);
        expect(seen).toEqual([6, 7]);
        ws.close();
        resolve();
      }, 800);
    });
  });
});
