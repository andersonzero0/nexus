import { describe, expect, it } from "vitest";
import { FALLBACK_AFTER_MS, initialLiveState, nextLiveState, type LiveState } from "../src/features/monitor/live-state";

const run = (start: LiveState, samples: Array<[connected: boolean, atMs: number]>): LiveState => samples.reduce((s, [connected, now]) => nextLiveState(s, { connected, now }), start);

describe("live view phases", () => {
  it("starts connecting, goes live on the first connected sample", () => {
    const s0 = initialLiveState(0);
    expect(s0.phase).toBe("starting");
    expect(run(s0, [[false, 1000]]).phase).toBe("starting");
    expect(run(s0, [[false, 1000], [true, 2000]])).toMatchObject({ phase: "live", connectedOnce: true, downSince: null });
  });

  it("falls back when no stream ever connects within the threshold", () => {
    expect(run(initialLiveState(0), [[false, 1000], [false, 2000], [false, FALLBACK_AFTER_MS]]).phase).toBe("fallback");
  });

  it("says Reconnecting after a drop, falls back after the threshold, and recovers to live", () => {
    const live = run(initialLiveState(0), [[true, 1000]]);
    const dropped = run(live, [[false, 5000]]);
    expect(dropped.phase).toBe("reconnecting");
    expect(run(dropped, [[false, 5000 + FALLBACK_AFTER_MS - 1]]).phase).toBe("reconnecting");
    const fb = run(dropped, [[false, 5000 + FALLBACK_AFTER_MS]]);
    expect(fb.phase).toBe("fallback");
    expect(run(fb, [[true, 20000]]).phase).toBe("live");
  });

  it("restarts the clock after each recovery", () => {
    const s = run(initialLiveState(0), [[true, 1000], [false, 2000], [true, 3000], [false, 4000]]);
    expect(s).toMatchObject({ phase: "reconnecting", downSince: 4000 });
  });
});
