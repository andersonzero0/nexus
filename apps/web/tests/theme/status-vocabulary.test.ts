import { AGENT_STATUSES, APPROVAL_REQUEST_STATUSES, ENVIRONMENT_STATES, EXECUTION_STATES, PROVIDER_STATUSES, RESOURCE_STATUSES } from "@nexus/contracts";
import { describe, expect, it } from "vitest";
import { APPROVAL_STATUS, STATUS_DOMAINS, statusEntry } from "../../src/shared/ui/status-vocabulary";

const ENUMS: Record<string, readonly string[]> = {
  execution: EXECUTION_STATES,
  environment: ENVIRONMENT_STATES,
  resource: RESOURCE_STATUSES,
  agent: AGENT_STATUSES,
  approval: APPROVAL_REQUEST_STATUSES,
  provider: PROVIDER_STATUSES,
};

describe("status vocabulary", () => {
  it.each(Object.entries(ENUMS))("%s: every contract value is covered", (domain, values) => {
    const table = STATUS_DOMAINS[domain as keyof typeof STATUS_DOMAINS] as Record<string, unknown>;
    for (const v of values) expect(table[v], `${domain}.${v}`).toBeDefined();
  });

  it.each(Object.entries(STATUS_DOMAINS))("%s: no two values share an icon (FR-006)", (_domain, table) => {
    const icons = Object.values(table as Record<string, { icon: string }>).map((x) => x.icon);
    expect(new Set(icons).size).toBe(icons.length);
  });

  it("labels equal the strings the pre-redesign UI rendered (us1–us5 match them with exact: true)", () => {
    expect(statusEntry("environment", "running").label).toBe("running");
    expect(statusEntry("resource", "available").label).toBe("available");
    expect(statusEntry("provider", "valid").label).toBe("valid");
    expect(statusEntry("execution", "waiting_for_approval").label).toBe("waiting for approval");
    expect(statusEntry("execution", "completed").label).toBe("completed");
    expect(statusEntry("execution", "outcome_unknown").label).toBe("outcome unknown");
    expect(APPROVAL_STATUS.pending.label).toBe("Waiting for you");
  });

  it("an unknown value from a newer server falls back to a neutral mark with the raw text", () => {
    expect(statusEntry("execution", "teleporting_soon")).toMatchObject({ label: "teleporting soon", tone: "neutral" });
  });
});
