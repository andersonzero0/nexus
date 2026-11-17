import { NexusError } from "../../src/common/errors.js";
import { describe, expect, it } from "vitest";
import { ConfirmService } from "../../src/modules/environments/confirm.service.js";

const OWNER = "00000000-0000-4000-8000-000000000001";
const ENV_A = "00000000-0000-4000-8000-0000000000aa";
const ENV_B = "00000000-0000-4000-8000-0000000000bb";
const busy = { executions: [{ id: "00000000-0000-4000-8000-000000000009", agentName: "A", state: "running" }], agents: [] };

describe("ConfirmService (FR-026)", () => {
  it("a token is valid for the same action, target and owner, for two minutes", () => {
    const c = new ConfirmService();
    let now = 1_000_000;
    c.now = () => now;
    const { token, expiresAt } = c.issue(OWNER, "environment.stop", ENV_A);
    expect(expiresAt.getTime()).toBe(now + 120_000);
    expect(c.verify(OWNER, "environment.stop", ENV_A, token)).toBe(true);
    now += 119_999;
    expect(c.verify(OWNER, "environment.stop", ENV_A, token)).toBe(true);
    now += 2;
    expect(c.verify(OWNER, "environment.stop", ENV_A, token)).toBe(false);
  });

  it("is bound to the action, the target and the owner", () => {
    const c = new ConfirmService();
    const { token } = c.issue(OWNER, "environment.stop", ENV_A);
    expect(c.verify(OWNER, "environment.restart", ENV_A, token)).toBe(false);
    expect(c.verify(OWNER, "environment.stop", ENV_B, token)).toBe(false);
    expect(c.verify("00000000-0000-4000-8000-000000000002", "environment.stop", ENV_A, token)).toBe(false);
  });

  it("rejects tampering, truncation and tokens minted by another instance (another key)", () => {
    const c = new ConfirmService();
    const { token } = c.issue(OWNER, "environment.delete", ENV_A);
    const [payload, mac] = token.split(".") as [string, string];
    for (const bad of ["", ".", payload, `${payload}.`, `.${mac}`, `${payload}.${mac}x`, `${payload}x.${mac}`, `${token}.more`, "not a token"]) expect(c.verify(OWNER, "environment.delete", ENV_A, bad), bad).toBe(false);
    expect(new ConfirmService().verify(OWNER, "environment.delete", ENV_A, token)).toBe(false);
  });

  it("require(): passes through when nothing is affected, or with a valid token; otherwise 409 with a fresh token", () => {
    const c = new ConfirmService();
    const target = { kind: "environment" as const, id: ENV_A, name: "Desk" };
    expect(() => { c.require(OWNER, "environment.stop", target, { executions: [], agents: [] }, undefined); }).not.toThrow();
    let thrown: unknown;
    try {
      c.require(OWNER, "environment.stop", target, busy, undefined);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(NexusError);
    const err = thrown as NexusError;
    expect(err.code).toBe("CONFIRMATION_REQUIRED");
    expect(err.status).toBe(409);
    const token = (err.options.context as { confirmToken: string }).confirmToken;
    expect(() => { c.require(OWNER, "environment.stop", target, busy, token); }).not.toThrow();
    expect(() => { c.require(OWNER, "environment.restart", target, busy, token); }).toThrow(NexusError);
  });
});
