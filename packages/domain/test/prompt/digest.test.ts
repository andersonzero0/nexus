import { describe, expect, it } from "vitest";
import { promptSettingsDigest, type PromptSettingsView } from "../../src/prompt/index.js";

const base: PromptSettingsView = { baseMode: "default", customText: null, remindersEnabled: true, lessonReview: false, memoryCeiling: 200, toolSelectionEnabled: true, toolLimitCount: 12, toolLimitTokens: 1500, pinnedToolKeys: [] };

describe("promptSettingsDigest", () => {
  it("is stable and order-independent for pins", () => {
    expect(promptSettingsDigest(base)).toBe(promptSettingsDigest({ ...base }));
    expect(promptSettingsDigest({ ...base, pinnedToolKeys: ["a", "b"] })).toBe(promptSettingsDigest({ ...base, pinnedToolKeys: ["b", "a"] }));
  });
  it("changes with every setting", () => {
    const d = promptSettingsDigest(base);
    for (const change of [{ baseMode: "off" }, { customText: "x" }, { remindersEnabled: false }, { lessonReview: true }, { memoryCeiling: 10 }, { toolSelectionEnabled: false }, { toolLimitCount: 5 }, { toolLimitTokens: 900 }, { pinnedToolKeys: ["fs.read"] }]) {
      expect(promptSettingsDigest({ ...base, ...change })).not.toBe(d);
    }
  });
  it("does not contain the custom text", () => {
    expect(promptSettingsDigest({ ...base, customText: "my-secret-rule" })).not.toContain("my-secret-rule");
  });
});
