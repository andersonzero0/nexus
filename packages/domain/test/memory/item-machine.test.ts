import { describe, expect, it } from "vitest";
import { ACTIVE, afterAgentWrite, afterOwnerWrite, approve } from "../../src/memory/index.js";

describe("memory item state machine", () => {
  it("agent saves a lesson with review on → pending(lesson_review)", () => {
    expect(afterAgentWrite({ type: "lesson", verbatim: false, lessonReview: true })).toEqual({ status: "pending", pendingReason: "lesson_review" });
  });
  it("agent saves a lesson with review off, or a preference/fact with review on → active", () => {
    expect(afterAgentWrite({ type: "lesson", verbatim: false, lessonReview: false })).toEqual(ACTIVE);
    expect(afterAgentWrite({ type: "preference", verbatim: false, lessonReview: true })).toEqual(ACTIVE);
    expect(afterAgentWrite({ type: "fact", verbatim: false, lessonReview: true })).toEqual(ACTIVE);
  });
  it("a verbatim hit → pending(verbatim_output) for any type and any setting, and wins over lesson review", () => {
    for (const type of ["preference", "lesson", "fact"] as const) {
      for (const lessonReview of [true, false]) expect(afterAgentWrite({ type, verbatim: true, lessonReview })).toEqual({ status: "pending", pendingReason: "verbatim_output" });
    }
  });
  it("an agent change of an approved lesson with review on → pending again, even when the type changes away from lesson", () => {
    expect(afterAgentWrite({ type: "lesson", previousType: "lesson", verbatim: false, lessonReview: true })).toEqual({ status: "pending", pendingReason: "lesson_review" });
    expect(afterAgentWrite({ type: "fact", previousType: "lesson", verbatim: false, lessonReview: true })).toEqual({ status: "pending", pendingReason: "lesson_review" });
    expect(afterAgentWrite({ type: "lesson", previousType: "fact", verbatim: false, lessonReview: true })).toEqual({ status: "pending", pendingReason: "lesson_review" });
    expect(afterAgentWrite({ type: "fact", previousType: "fact", verbatim: false, lessonReview: true })).toEqual(ACTIVE);
  });
  it("owner add, teach and edits are always active; approve turns pending into active; only a pending item can be approved", () => {
    expect(afterOwnerWrite()).toEqual(ACTIVE);
    expect(approve({ status: "pending", pendingReason: "verbatim_output" })).toEqual(ACTIVE);
    expect(() => approve(ACTIVE)).toThrow();
  });
});
