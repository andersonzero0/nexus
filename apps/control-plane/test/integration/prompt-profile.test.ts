import type { UserSettings } from "@nexus/contracts";
import type { TestApiClient } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "../helpers/app-harness.js";
import { loggedInClient } from "../helpers/scenario.js";

let h: Harness;
let c: TestApiClient;
beforeAll(async () => {
  h = await startHarness();
  c = await loggedInClient(h);
}, 240_000);
afterAll(async () => {
  await (h as Harness | undefined)?.stop();
});

const hostZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const issuePaths = (body: unknown): string[] => ((body as { issues?: Array<{ path: Array<string | number> }> }).issues ?? []).map((i) => i.path.join("."));

describe("owner profile (FR-013, FR-018)", () => {
  it("starts empty and reports the host time zone as the effective one", async () => {
    const s = (await c.get<UserSettings>("/settings")).body;
    expect(s.profile).toEqual({ addressAs: null, language: null, timezone: null, units: null });
    expect(s.profileTimezoneEffective).toBe(hostZone);
  });

  it("PATCH persists the profile and audits settings.updated with the field names, never the values", async () => {
    const r = await c.patch<UserSettings>("/settings", { profile: { timezone: "America/Sao_Paulo", addressAs: "Ana", language: "Portuguese (Brazil)", units: "metric" } });
    expect(r.status).toBe(200);
    expect(r.body.profile).toEqual({ addressAs: "Ana", language: "Portuguese (Brazil)", timezone: "America/Sao_Paulo", units: "metric" });
    expect(r.body.profileTimezoneEffective).toBe("America/Sao_Paulo");
    expect((await c.get<UserSettings>("/settings")).body.profile.addressAs).toBe("Ana");
    const audit = (await h.sql.query<Record<string, unknown>>("SELECT details FROM nexus.audit_records WHERE action = 'settings.updated' ORDER BY at DESC LIMIT 1")).rows[0];
    expect((audit?.["details"] as { changed: string[] }).changed.sort()).toEqual(["profile.addressAs", "profile.language", "profile.timezone", "profile.units"]);
    expect(JSON.stringify(audit)).not.toContain("Ana");
  });

  it("a partial patch keeps the other fields and null clears one", async () => {
    expect((await c.patch<UserSettings>("/settings", { profile: { units: "imperial" } })).body.profile).toEqual({ addressAs: "Ana", language: "Portuguese (Brazil)", timezone: "America/Sao_Paulo", units: "imperial" });
    const cleared = (await c.patch<UserSettings>("/settings", { profile: { timezone: null, addressAs: null } })).body;
    expect(cleared.profile).toEqual({ addressAs: null, language: "Portuguese (Brazil)", timezone: null, units: "imperial" });
    expect(cleared.profileTimezoneEffective).toBe(hostZone);
  });

  it("rejects an invalid IANA zone, over-long values and a client-set effective zone with VALIDATION_FAILED at the field", async () => {
    const bad = await c.patch<{ code: string }>("/settings", { profile: { timezone: "Mars/Base" } });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe("VALIDATION_FAILED");
    expect(issuePaths(bad.body)).toContain("profile.timezone");
    expect(issuePaths((await c.patch("/settings", { profile: { addressAs: "a".repeat(81) } })).body)).toContain("profile.addressAs");
    expect(issuePaths((await c.patch("/settings", { profile: { language: "l".repeat(41) } })).body)).toContain("profile.language");
    expect((await c.patch("/settings", { profileTimezoneEffective: "UTC" })).status).toBe(400);
  });

  it("addressAs is redacted before it is stored", async () => {
    const secret = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH";
    await c.patch("/settings", { profile: { addressAs: `Ana ${secret}` } });
    const stored = (await h.sql.query<Record<string, unknown>>("SELECT profile_address_as FROM nexus.user_settings")).rows[0]?.["profile_address_as"] as string;
    expect(stored).not.toContain(secret);
    expect((await c.get<UserSettings>("/settings")).body.profile.addressAs).not.toContain(secret);
  });
});
