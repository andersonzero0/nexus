import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { clearStaleProfileLock } from "../src/browser.js";

let dir: string | undefined;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("clearStaleProfileLock", () => {
  it("removes the Singleton* locks a replaced container left on the profile (dangling symlinks included) and keeps the profile data", () => {
    dir = mkdtempSync(join(tmpdir(), "nexus-profile-"));
    symlinkSync("3112bf67460d-397", join(dir, "SingletonLock"));
    symlinkSync("/tmp/org.chromium.Chromium.gone/SingletonSocket", join(dir, "SingletonSocket"));
    symlinkSync("2383702538165142801", join(dir, "SingletonCookie"));
    writeFileSync(join(dir, "Preferences"), "{}");
    clearStaleProfileLock(dir);
    for (const name of ["SingletonLock", "SingletonSocket", "SingletonCookie"]) expect(existsSync(join(dir, name))).toBe(false);
    expect(existsSync(join(dir, "Preferences"))).toBe(true);
  });

  it("does nothing on a clean or missing profile", () => {
    dir = mkdtempSync(join(tmpdir(), "nexus-profile-"));
    expect(() => { clearStaleProfileLock(dir as string); }).not.toThrow();
    expect(() => { clearStaleProfileLock(join(dir as string, "missing")); }).not.toThrow();
  });
});
