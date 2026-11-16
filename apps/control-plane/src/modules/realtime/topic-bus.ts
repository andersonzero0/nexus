import type { Topic } from "@nexus/contracts";

/** What a connection must expose to receive topic traffic. */
export interface BusSubscriber {
  deliver(topic: Topic, event: Record<string, unknown>, seq: number | undefined): void;
}

/** In-process pub/sub: topic → subscribers. Delivery is synchronous; backpressure is the socket's. */
export class TopicBus {
  private readonly subs = new Map<Topic, Set<BusSubscriber>>();

  subscribe(topic: Topic, sub: BusSubscriber): void {
    let set = this.subs.get(topic);
    if (!set) {
      set = new Set();
      this.subs.set(topic, set);
    }
    set.add(sub);
  }

  unsubscribe(topic: Topic, sub: BusSubscriber): void {
    const set = this.subs.get(topic);
    if (!set) return;
    set.delete(sub);
    if (set.size === 0) this.subs.delete(topic);
  }

  publish(topic: Topic, event: Record<string, unknown>, seq?: number): void {
    const set = this.subs.get(topic);
    if (!set) return;
    for (const sub of [...set]) {
      try {
        sub.deliver(topic, event, seq);
      } catch {
        // a failing subscriber must not break delivery to others
      }
    }
  }

  subscriberCount(topic: Topic): number {
    return this.subs.get(topic)?.size ?? 0;
  }
}
