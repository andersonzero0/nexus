import { describe, expect, it } from "vitest";
import { parseStreamUrl, safeUpstreamPath } from "../../src/modules/environments/stream-proxy/stream-proxy.service.js";

const ENV = "00000000-0000-4000-8000-000000000001";

describe("stream upstream path allowlist", () => {
  it("allows exactly what the stock Selkies client requests", () => {
    for (const p of ["/", "/index.html", "/selkies-core.js", "/manifest.json", "/favicon.ico", "/icon.png", "/icon-512.png", "/selkies.svg", "/assets/index-B4cmJCK2.js", "/assets/inter-latin-wght-normal-Dx4kXJAl.woff2", "/codecs/libopus-wasm/index.js", "/api/websockets", "/api/status"]) {
      expect(safeUpstreamPath(p), p).toBe(true);
    }
  });

  it("refuses control endpoints, TURN credentials and anything not listed", () => {
    for (const p of ["/api/tokens", "/api/files", "/api/sessions/x", "/api/switch", "/api/recording", "/api/turn", "/api/status/x", "/jsdb/mac/2dc8-6728.json", "/assets/a/b.js", "/assets/", "/new-endpoint", "/.env", "/_internal"]) {
      expect(safeUpstreamPath(p), p).toBe(false);
    }
  });

  it("keeps refusing path tricks", () => {
    for (const p of ["//evil.example", "/\\evil", "/api/%74okens", "/assets/%2e%2e/x", "/assets/../api/tokens", "/a//b"]) {
      expect(safeUpstreamPath(p), p).toBe(false);
    }
  });

  it("parses a stream URL and drops credentials from the query", () => {
    expect(parseStreamUrl(`/api/environments/${ENV}/stream/view/api/status?token=x&nexus_token=y&a=1`)).toMatchObject({ environmentId: ENV, mode: "view", rest: "/api/status?a=1" });
    expect(parseStreamUrl(`/api/environments/${ENV}/stream/view/api/tokens`)?.rest).toBeUndefined();
  });
});
