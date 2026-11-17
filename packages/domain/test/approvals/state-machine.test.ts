import { describe, expect, it } from "vitest";
import {
  APPROVAL_STATUSES,
  APPROVAL_TRANSITIONS,
  DomainError,
  canTransitionApproval,
  expiryOf,
  isDecidedApproval,
  isExpired,
  permitsExecution,
  transitionApproval,
  type ApprovalStatus,
} from "../../src/index.js";

describe("approval-request state machine (T179)", () => {
  it("pending moves to exactly approved, rejected, expired or cancelled", () => {
    expect([...APPROVAL_TRANSITIONS.pending].sort()).toEqual(["approved", "cancelled", "expired", "rejected"]);
    for (const to of ["approved", "rejected", "expired", "cancelled"] as const) expect(transitionApproval("pending", to)).toBe(to);
  });

  it("terminal states are immutable: no move out of any decided state", () => {
    const decided = APPROVAL_STATUSES.filter((s) => s !== "pending");
    for (const from of decided) {
      expect(APPROVAL_TRANSITIONS[from]).toEqual([]);
      for (const to of APPROVAL_STATUSES) expect(canTransitionApproval(from, to)).toBe(false);
    }
  });

  it("a second decision fails with APPROVAL_ALREADY_DECIDED, including rejected → approved", () => {
    for (const from of ["approved", "rejected", "expired", "cancelled"] as const) {
      for (const to of ["approved", "rejected"] as const) {
        try {
          transitionApproval(from, to);
          expect.unreachable("must throw");
        } catch (e) {
          expect(e).toBeInstanceOf(DomainError);
          expect((e as DomainError).code).toBe("APPROVAL_ALREADY_DECIDED");
        }
      }
    }
  });

  it("pending → pending is an invalid transition, not a decision", () => {
    expect(() => transitionApproval("pending", "pending")).toThrowError(expect.objectContaining({ code: "INVALID_TRANSITION" }) as Error);
  });

  it("only `approved` permits execution (FR-041)", () => {
    const permitted = APPROVAL_STATUSES.filter((s: ApprovalStatus) => permitsExecution(s));
    expect(permitted).toEqual(["approved"]);
    expect(isDecidedApproval("pending")).toBe(false);
    expect(isDecidedApproval("approved")).toBe(true);
  });

  it("expiry: null never expires, a past instant expires, a future one does not", () => {
    const now = new Date("2026-11-17T12:00:00Z");
    expect(isExpired(null, now)).toBe(false);
    expect(isExpired(new Date("2026-11-17T11:59:59Z"), now)).toBe(true);
    expect(isExpired(now, now)).toBe(true);
    expect(isExpired(new Date("2026-11-17T12:00:01Z"), now)).toBe(false);
    expect(expiryOf(now, null)).toBeNull();
    expect(expiryOf(now, 60)?.toISOString()).toBe("2026-11-17T12:01:00.000Z");
  });
});
