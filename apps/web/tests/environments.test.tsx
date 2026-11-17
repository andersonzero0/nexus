import { LINUX_DESKTOP_MANIFEST, type EnvironmentTemplate } from "@nexus/contracts";
import { describe, expect, it } from "vitest";
import { buildCreateBody } from "../src/features/environments/environments-page";
import { invalidationFor, environmentKeys } from "../src/features/environments/api";

const template: EnvironmentTemplate = { id: "00000000-0000-4000-8000-000000000001", key: "linux-desktop", name: "Linux desktop", imageStatus: "ready", imageError: null, manifest: LINUX_DESKTOP_MANIFEST };
const ok = { name: "Research", cpuCores: "2", memoryMb: "4096", resolution: "1280×720" };

describe("environment create form", () => {
  it("builds a body from valid values", () => {
    expect(buildCreateBody(template, ok)).toEqual({ body: { name: "Research", templateId: template.id, cpuCores: 2, memoryMb: 4096, resolution: { width: 1280, height: 720 }, startNow: true } });
  });

  it("rejects values outside the manifest bounds", () => {
    const r = buildCreateBody(template, { name: " ", cpuCores: "99", memoryMb: "100", resolution: "1x1" });
    expect(r).toHaveProperty("errors");
    if ("errors" in r) expect(Object.keys(r.errors).sort()).toEqual(["cpuCores", "memoryMb", "name", "resolution"]);
  });

  it("rejects fractional memory", () => {
    const r = buildCreateBody(template, { ...ok, memoryMb: "4096.5" });
    expect(r).toHaveProperty("errors.memoryMb");
  });
});

describe("environments live deltas", () => {
  it("refetches the list on environment changes and templates on image progress", () => {
    expect(invalidationFor({ type: "environment.changed" })).toEqual([environmentKeys.list]);
    expect(invalidationFor({ type: "template.image_progress" })).toEqual([environmentKeys.templates]);
  });
  it("ignores utilization deltas and junk", () => {
    expect(invalidationFor({ type: "environment.utilization" })).toEqual([]);
    expect(invalidationFor("nope")).toEqual([]);
  });
});
