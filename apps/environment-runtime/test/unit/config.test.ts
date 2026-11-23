import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadRuntimeConfig } from "../../src/config.js";

describe("loadRuntimeConfig", () => {
  it("expands a leading ~ in NEXUS_DATA (the .env value is not shell-expanded)", () => {
    const c = loadRuntimeConfig({ NEXUS_DATA: "~/.local/share/nexus" });
    expect(c.dataDir).toBe(join(homedir(), ".local/share/nexus"));
    expect(c.socketPath.startsWith(homedir())).toBe(true);
    expect(c.tokenPath.startsWith(homedir())).toBe(true);
  });
  it("keeps an absolute NEXUS_DATA untouched", () => {
    expect(loadRuntimeConfig({ NEXUS_DATA: "/srv/nexus" }).dataDir).toBe("/srv/nexus");
  });
});
