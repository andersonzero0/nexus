import { STREAM_QUALITY_SETTINGS } from "@nexus/contracts";
import { describe, expect, it } from "vitest";
import { applyStreamQuality } from "../../src/modules/environments/stream-proxy/stream-quality.js";

const parse = (frame: string | undefined): Record<string, unknown> => JSON.parse((frame ?? "").slice("SETTINGS,".length)) as Record<string, unknown>;

describe("stream quality", () => {
  it("overrides framerate and CRF per quality and leaves other settings alone", () => {
    for (const q of ["low", "balanced", "high"] as const) {
      expect(parse(applyStreamQuality('SETTINGS,{"framerate":60,"video_crf":10,"encoder":"x264enc"}', q))).toEqual({ ...STREAM_QUALITY_SETTINGS[q], encoder: "x264enc" });
    }
  });

  it("adds the quality keys to `picked` so they count as chosen", () => {
    expect(parse(applyStreamQuality('SETTINGS,{"picked":["encoder","framerate"]}', "low"))["picked"]).toEqual(["encoder", "framerate", "video_crf"]);
  });

  it("forwards anything that is not a well-formed SETTINGS object unchanged", () => {
    for (const f of ["m,10,20", "SETTINGS,not json", "SETTINGS,[1]", "SETTINGS,null", "SETTINGS,\"x\"", `SETTINGS,{"a":"${"x".repeat(70_000)}"}`]) {
      expect(applyStreamQuality(f, "low"), f.slice(0, 20)).toBeUndefined();
    }
  });
});
