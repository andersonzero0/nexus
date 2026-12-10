import { describe, expect, it } from "vitest";
import { legacyTarget } from "../../src/app/legacy-redirects";

const ID = "0193a5a0-7c1e-7b2a-9d3e-1a2b3c4d5e6f";
const OTHER = "0193a5a0-7c1e-7b2a-9d3e-aaaaaaaaaaaa";

describe("legacyTarget", () => {
  it("sends an agent panel with a conversation to the chat page", () => {
    expect(legacyTarget({ open: `agent:${ID}`, conversation: OTHER })).toEqual({ to: "/c/$conversationId", params: { conversationId: OTHER } });
  });

  it("keeps every other open panel on the map", () => {
    expect(legacyTarget({ open: `agent:${ID}` })).toEqual({ to: "/map", search: { open: `agent:${ID}` } });
    expect(legacyTarget({ open: `env:${ID}` })).toEqual({ to: "/map", search: { open: `env:${ID}` } });
    expect(legacyTarget({ open: `res:${ID}` })).toEqual({ to: "/map", search: { open: `res:${ID}` } });
    expect(legacyTarget({ open: "models" })).toEqual({ to: "/map", search: { open: "models" } });
  });

  it("stays on Home when there is nothing to carry over", () => {
    expect(legacyTarget({})).toBeNull();
    expect(legacyTarget({ conversation: OTHER })).toBeNull();
  });
});
