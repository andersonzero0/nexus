import { describe, expect, it } from "vitest";
import { providerErrorMessage } from "../../src/engine/port.js";

describe("providerErrorMessage", () => {
  it("keeps the plain message of an OpenAI-style error", () => {
    expect(providerErrorMessage(JSON.stringify({ error: { message: "bad key" } }), "x")).toBe("bad key");
  });
  it("adds the upstream cause a router such as OpenRouter keeps in metadata", () => {
    const raw = JSON.stringify({ error: { message: "Provider returned error", code: 400, metadata: { provider_name: "Google AI Studio", raw: { error: { message: "tool schema not supported" } } } } });
    expect(providerErrorMessage(raw, "x")).toBe('Provider returned error (Google AI Studio: {"error":{"message":"tool schema not supported"}})');
  });
  it("caps the upstream text", () => {
    const raw = JSON.stringify({ error: { message: "m", metadata: { raw: "z".repeat(5000) } } });
    expect(providerErrorMessage(raw, "x").length).toBeLessThanOrEqual(600);
  });
  it("falls back for a body that is neither", () => {
    expect(providerErrorMessage("", "fallback")).toBe("fallback");
  });
});
