import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadBridgeConfig } from "../../src/config.js";

describe("loadBridgeConfig", () => {
  it("expands a leading ~ in NEXUS_DATA (the .env value is not shell-expanded)", () => {
    const c = loadBridgeConfig({ NEXUS_DATA: "~/.local/share/nexus" });
    expect(c.dataDir).toBe(join(homedir(), ".local/share/nexus"));
    expect(c.socketPath.startsWith(homedir())).toBe(true);
    expect(c.tokenPath.startsWith(homedir())).toBe(true);
  });
  it("keeps an absolute NEXUS_DATA untouched", () => {
    expect(loadBridgeConfig({ NEXUS_DATA: "/srv/nexus" }).dataDir).toBe("/srv/nexus");
  });
});
