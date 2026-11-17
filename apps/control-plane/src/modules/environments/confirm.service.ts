import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { CONFIRM_TOKEN_TTL_S, type AffectedExecution, type AgentRef, type ConfirmAction } from "@nexus/contracts";
import { NexusError } from "../../common/errors.js";

export interface ConfirmTarget {
  readonly kind: "environment" | "resource";
  readonly id: string;
  readonly name: string;
}

/**
 * Confirmation tokens for destructive actions on work in progress (FR-026, rest-api "Confirmation flow").
 * A token is an HMAC over `action | target | owner | expiry`, so it is valid only for the SAME action on the SAME
 * target by the SAME user, for 2 minutes. Nothing is stored: the key lives in this process, so a restart simply makes
 * outstanding tokens ask for a fresh confirmation, which is the safe direction.
 */
@Injectable()
export class ConfirmService {
  private readonly key = randomBytes(32);
  /** Replaceable clock (tests move time instead of waiting two minutes). */
  now: () => number = Date.now;

  private sign(payload: string): string {
    return createHmac("sha256", this.key).update(payload).digest("base64url");
  }

  issue(ownerId: string, action: ConfirmAction, targetId: string): { token: string; expiresAt: Date } {
    const expiresAt = new Date(this.now() + CONFIRM_TOKEN_TTL_S * 1000);
    const payload = Buffer.from(JSON.stringify([action, targetId, ownerId, expiresAt.getTime()])).toString("base64url");
    return { token: `${payload}.${this.sign(payload)}`, expiresAt };
  }

  verify(ownerId: string, action: ConfirmAction, targetId: string, token: string): boolean {
    const [payload, mac, extra] = token.split(".");
    if (!payload || !mac || extra !== undefined) return false;
    const expected = Buffer.from(this.sign(payload));
    const given = Buffer.from(mac);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return false;
    try {
      const [a, t, o, exp] = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as [unknown, unknown, unknown, unknown];
      return a === action && t === targetId && o === ownerId && typeof exp === "number" && exp >= this.now();
    } catch {
      return false;
    }
  }

  /**
   * Lets the call through when nothing is affected, or when `token` proves the user confirmed this very action.
   * Otherwise throws `409 CONFIRMATION_REQUIRED` with what is affected and a fresh token to repeat the call with.
   */
  require(ownerId: string, action: ConfirmAction, target: ConfirmTarget, affected: { executions: AffectedExecution[]; agents: AgentRef[] }, token: string | undefined): void {
    if (affected.executions.length === 0) return;
    if (token !== undefined && this.verify(ownerId, action, target.id, token)) return;
    const { token: confirmToken, expiresAt } = this.issue(ownerId, action, target.id);
    const n = affected.executions.length;
    throw new NexusError(
      "CONFIRMATION_REQUIRED",
      token === undefined
        ? `${String(n)} running execution(s) use this ${target.kind}; confirm to ${action.split(".")[1] ?? "continue"} it`
        : "The confirmation expired or belongs to a different action; confirm again",
      { context: { action, target: { ...target }, affected: { executions: affected.executions, agents: affected.agents }, confirmToken, expiresAt: expiresAt.toISOString() } },
    );
  }
}
