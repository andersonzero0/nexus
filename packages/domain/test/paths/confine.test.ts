import { linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync, existsSync, lstatSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ConfinedRoot, ConfinementError, isInsideRoot, normalizeRelativePath, resolveAllowedCwd, verifyDescriptorInside } from "../../src/paths/confine.js";

/** Real filesystem: every escape below is attempted against actual symlinks / hard links in a throwaway directory. */
let outer: string;
let rootDir: string;
let root: ConfinedRoot;
const SECRET = "OUTSIDE-SECRET";

const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "no error";
  } catch (e) {
    return e instanceof ConfinementError ? e.code : `unexpected: ${String(e)}`;
  }
};
const readAll = async (raw: string): Promise<string> => {
  const h = await root.openFile(raw, "read");
  try {
    return (await h.readFile()).toString("utf8");
  } finally {
    await h.close();
  }
};

beforeAll(() => {
  outer = realpathSync(mkdtempSync(join(tmpdir(), "nexus-confine-")));
});
afterAll(() => {
  rmSync(outer, { recursive: true, force: true });
});
beforeEach(async () => {
  rmSync(join(outer, "share"), { recursive: true, force: true });
  rootDir = join(outer, "share");
  mkdirSync(join(rootDir, "docs", "deep"), { recursive: true });
  writeFileSync(join(rootDir, "docs", "readme.md"), "hello");
  writeFileSync(join(rootDir, "docs", "deep", "x.txt"), "deep");
  writeFileSync(join(outer, "secret.txt"), SECRET);
  mkdirSync(join(outer, "outside-dir"), { recursive: true });
  writeFileSync(join(outer, "outside-dir", "inner.txt"), SECRET);
  // a sibling whose name starts with the root's name: the classic startsWith trap
  rmSync(join(outer, "share-evil"), { recursive: true, force: true });
  mkdirSync(join(outer, "share-evil"), { recursive: true });
  writeFileSync(join(outer, "share-evil", "loot.txt"), SECRET);
  root = await ConfinedRoot.open(rootDir);
});

describe("normalizeRelativePath", () => {
  it("returns the segments of a relative path and drops empty and . segments", () => {
    expect(normalizeRelativePath("docs/readme.md")).toEqual(["docs", "readme.md"]);
    expect(normalizeRelativePath("./docs//deep/")).toEqual(["docs", "deep"]);
    expect(normalizeRelativePath("")).toEqual([]);
    expect(normalizeRelativePath(".")).toEqual([]);
  });

  it.each([
    ["absolute path", "/etc/passwd"],
    ["parent traversal", "../secret.txt"],
    ["embedded traversal", "docs/../../secret.txt"],
    ["NUL byte", "docs/a\0b"],
    ["windows drive", "C:\\Windows"],
    ["backslash", "docs\\..\\x"],
  ])("rejects %s", (_n, raw) => {
    expect(() => normalizeRelativePath(raw)).toThrowError(ConfinementError);
    try {
      normalizeRelativePath(raw);
    } catch (e) {
      expect((e as ConfinementError).code).toBe("HOST_PATH_OUTSIDE_ROOT");
    }
  });

  it("rejects an over-long segment", () => {
    expect(() => normalizeRelativePath("a".repeat(256))).toThrowError(ConfinementError);
  });
});

describe("isInsideRoot", () => {
  it("accepts the root and anything below it, never a sibling that shares the prefix", () => {
    expect(isInsideRoot("/srv/share", "/srv/share")).toBe(true);
    expect(isInsideRoot("/srv/share", "/srv/share/a/b")).toBe(true);
    expect(isInsideRoot("/srv/share", "/srv/share-evil/loot")).toBe(false);
    expect(isInsideRoot("/srv/share", "/srv")).toBe(false);
    expect(isInsideRoot("/srv/share", "/srv/share/../x")).toBe(false);
    expect(isInsideRoot("/", "/etc")).toBe(true);
  });
});

describe("ConfinedRoot.open", () => {
  it("canonicalizes the root and requires a directory", async () => {
    symlinkSync(rootDir, join(outer, "link-to-share"));
    expect((await ConfinedRoot.open(join(outer, "link-to-share"))).real).toBe(rootDir);
    expect(await code(ConfinedRoot.open(join(rootDir, "docs", "readme.md")))).toBe("HOST_NOT_A_DIRECTORY");
    expect(await code(ConfinedRoot.open(join(outer, "nope")))).toBe("HOST_NOT_FOUND");
    expect(await code(ConfinedRoot.open("relative/path"))).toBe("HOST_PATH_OUTSIDE_ROOT");
  });

  it("refuses a root that no longer resolves to the canonical path it was enabled with", async () => {
    rmSync(join(outer, "swap"), { recursive: true, force: true });
    symlinkSync(rootDir, join(outer, "swap"));
    expect(await code(ConfinedRoot.open(join(outer, "swap"), rootDir))).toBe("no error");
    rmSync(join(outer, "swap"));
    symlinkSync(join(outer, "outside-dir"), join(outer, "swap"));
    expect(await code(ConfinedRoot.open(join(outer, "swap"), rootDir))).toBe("HOST_SYMLINK_ESCAPE");
  });
});

describe("reading", () => {
  it("reads and lists inside the root", async () => {
    expect(await readAll("docs/readme.md")).toBe("hello");
    expect(await readAll("./docs/deep/x.txt")).toBe("deep");
    const dir = await root.openDirectory("docs");
    await dir.handle.close();
    expect(dir.real).toBe(join(rootDir, "docs"));
    const top = await root.openDirectory(".");
    await top.handle.close();
    expect(top.real).toBe(rootDir);
  });

  it("rejects absolute paths, .. and NUL with HOST_PATH_OUTSIDE_ROOT", async () => {
    for (const raw of ["/etc/passwd", "../secret.txt", "docs/../../secret.txt", "docs/a\0b"]) {
      expect(await code(root.openFile(raw, "read")), raw).toBe("HOST_PATH_OUTSIDE_ROOT");
    }
  });

  it("does not follow a symlink to a file outside the root", async () => {
    symlinkSync(join(outer, "secret.txt"), join(rootDir, "docs", "link.txt"));
    expect(await code(root.openFile("docs/link.txt", "read"))).toBe("HOST_SYMLINK_ESCAPE");
  });

  it("does not follow a relative symlink that climbs out of the root", async () => {
    symlinkSync("../../secret.txt", join(rootDir, "docs", "climb.txt"));
    expect(await code(root.openFile("docs/climb.txt", "read"))).toBe("HOST_SYMLINK_ESCAPE");
  });

  it("does not traverse a symlinked directory that points outside", async () => {
    symlinkSync(join(outer, "outside-dir"), join(rootDir, "escape"));
    expect(await code(root.openFile("escape/inner.txt", "read"))).toBe("HOST_SYMLINK_ESCAPE");
    expect(await code(root.openDirectory("escape"))).toBe("HOST_SYMLINK_ESCAPE");
  });

  it("does not follow a dangling symlink whose target is outside", async () => {
    symlinkSync(join(outer, "does-not-exist"), join(rootDir, "dangling"));
    expect(await code(root.openFile("dangling", "read"))).toBe("HOST_SYMLINK_ESCAPE");
  });

  it("does not follow a symlink to a sibling sharing the root's name prefix", async () => {
    symlinkSync(join(outer, "share-evil", "loot.txt"), join(rootDir, "evil"));
    expect(await code(root.openFile("evil", "read"))).toBe("HOST_SYMLINK_ESCAPE");
  });

  it("follows a symlink that stays inside the root (resolved, then opened without following)", async () => {
    symlinkSync(join(rootDir, "docs", "readme.md"), join(rootDir, "alias.md"));
    symlinkSync("deep", join(rootDir, "docs", "shortcut"));
    expect(await readAll("alias.md")).toBe("hello");
    expect(await readAll("docs/shortcut/x.txt")).toBe("deep");
  });

  it("refuses a hard link to a file outside the root", async () => {
    linkSync(join(outer, "secret.txt"), join(rootDir, "docs", "hard.txt"));
    expect(await code(root.openFile("docs/hard.txt", "read"))).toBe("HOST_SYMLINK_ESCAPE");
  });

  it("reports a missing file and a directory-as-file distinctly", async () => {
    expect(await code(root.openFile("docs/missing.txt", "read"))).toBe("HOST_NOT_FOUND");
    expect(await code(root.openFile("docs", "read"))).toBe("HOST_NOT_A_FILE");
    expect(await code(root.openDirectory("docs/readme.md"))).toBe("HOST_NOT_A_DIRECTORY");
  });
});

describe("writing", () => {
  it("creates a file and its missing parents inside the root", async () => {
    const h = await root.openFile("notes/2026/todo.txt", "create");
    await h.writeFile("ship");
    await h.close();
    expect(readFileSync(join(rootDir, "notes", "2026", "todo.txt"), "utf8")).toBe("ship");
  });

  it("create refuses to overwrite, overwrite truncates", async () => {
    expect(await code(root.openFile("docs/readme.md", "create"))).toBe("HOST_ALREADY_EXISTS");
    const h = await root.openFile("docs/readme.md", "overwrite");
    await h.truncate(0);
    await h.writeFile("new");
    await h.close();
    expect(readFileSync(join(rootDir, "docs", "readme.md"), "utf8")).toBe("new");
  });

  it("never creates anything outside the root through a symlinked directory", async () => {
    symlinkSync(join(outer, "outside-dir"), join(rootDir, "escape"));
    expect(await code(root.openFile("escape/pwned.txt", "create"))).toBe("HOST_SYMLINK_ESCAPE");
    expect(await code(root.openFile("escape/new-dir/pwned.txt", "create"))).toBe("HOST_SYMLINK_ESCAPE");
    expect(existsSync(join(outer, "outside-dir", "pwned.txt"))).toBe(false);
    expect(existsSync(join(outer, "outside-dir", "new-dir"))).toBe(false);
  });

  it("never writes through a final symlink, even one that stays inside the root", async () => {
    symlinkSync(join(outer, "secret.txt"), join(rootDir, "docs", "link.txt"));
    symlinkSync(join(rootDir, "docs", "readme.md"), join(rootDir, "docs", "inner-link.md"));
    expect(await code(root.openFile("docs/link.txt", "overwrite"))).toBe("HOST_SYMLINK_ESCAPE");
    expect(await code(root.openFile("docs/inner-link.md", "overwrite"))).toBe("HOST_SYMLINK_ESCAPE");
    expect(readFileSync(join(outer, "secret.txt"), "utf8")).toBe(SECRET);
  });

  it("refuses to write through a hard link to an outside file", async () => {
    linkSync(join(outer, "secret.txt"), join(rootDir, "docs", "hard.txt"));
    expect(await code(root.openFile("docs/hard.txt", "overwrite"))).toBe("HOST_SYMLINK_ESCAPE");
    expect(readFileSync(join(outer, "secret.txt"), "utf8")).toBe(SECRET);
  });

  it("refuses traversal and absolute targets", async () => {
    expect(await code(root.openFile("../pwned.txt", "create"))).toBe("HOST_PATH_OUTSIDE_ROOT");
    expect(await code(root.openFile("/tmp/pwned.txt", "create"))).toBe("HOST_PATH_OUTSIDE_ROOT");
    expect(await code(root.openFile("", "create"))).toBe("HOST_NOT_A_FILE");
  });
});

describe("remove", () => {
  it("removes a file and an empty directory, never a non-empty one", async () => {
    await root.remove("docs/deep/x.txt");
    expect(existsSync(join(rootDir, "docs", "deep", "x.txt"))).toBe(false);
    await root.remove("docs/deep");
    expect(existsSync(join(rootDir, "docs", "deep"))).toBe(false);
    expect(await code(root.remove("docs"))).toBe("HOST_NOT_EMPTY");
    expect(existsSync(join(rootDir, "docs", "readme.md"))).toBe(true);
  });

  it("removes a symlink itself and never its target", async () => {
    symlinkSync(join(outer, "secret.txt"), join(rootDir, "docs", "link.txt"));
    await root.remove("docs/link.txt");
    expect(lstatOrNull(join(rootDir, "docs", "link.txt"))).toBeNull();
    expect(readFileSync(join(outer, "secret.txt"), "utf8")).toBe(SECRET);
  });

  it("cannot delete outside through a symlinked directory, traversal, or the root itself", async () => {
    symlinkSync(join(outer, "outside-dir"), join(rootDir, "escape"));
    expect(await code(root.remove("escape/inner.txt"))).toBe("HOST_SYMLINK_ESCAPE");
    expect(existsSync(join(outer, "outside-dir", "inner.txt"))).toBe(true);
    expect(await code(root.remove("../secret.txt"))).toBe("HOST_PATH_OUTSIDE_ROOT");
    expect(await code(root.remove("."))).toBe("HOST_PATH_OUTSIDE_ROOT");
    expect(existsSync(join(outer, "secret.txt"))).toBe(true);
    expect(await code(root.remove("docs/missing"))).toBe("HOST_NOT_FOUND");
  });
});

describe("verifyDescriptorInside (the /proc/self/fd re-check)", () => {
  it("accepts a descriptor inside the root and rejects one outside, whatever path was used to open it", async () => {
    const inside = await open(join(rootDir, "docs", "readme.md"), "r");
    const outside = await open(join(outer, "secret.txt"), "r");
    try {
      await expect(verifyDescriptorInside(inside, rootDir)).resolves.toBe(join(rootDir, "docs", "readme.md"));
      expect(await code(verifyDescriptorInside(outside, rootDir))).toBe("HOST_SYMLINK_ESCAPE");
    } finally {
      await inside.close();
      await outside.close();
    }
  });

  it("rejects a descriptor of a file that was deleted after the check", async () => {
    const h = await open(join(rootDir, "docs", "readme.md"), "r");
    rmSync(join(rootDir, "docs", "readme.md"));
    try {
      expect(await code(verifyDescriptorInside(h, rootDir))).toBe("HOST_NOT_FOUND");
    } finally {
      await h.close();
    }
  });
});

describe("resolveAllowedCwd", () => {
  it("accepts an allowed directory and its subdirectories and returns the canonical path", async () => {
    expect(await resolveAllowedCwd([rootDir], rootDir)).toBe(rootDir);
    expect(await resolveAllowedCwd([rootDir], join(rootDir, "docs", "deep"))).toBe(join(rootDir, "docs", "deep"));
  });

  it("rejects relative paths, other directories, prefix siblings, files and NUL", async () => {
    for (const cwd of ["docs", ".", join(outer, "outside-dir"), join(outer, "share-evil"), join(rootDir, "docs", "readme.md"), `${rootDir}/a\0b`, join(rootDir, "..")]) {
      expect(await code(resolveAllowedCwd([rootDir], cwd)), cwd).toBe("HOST_CWD_NOT_ALLOWED");
    }
  });

  it("does not let a symlink inside an allowed directory lead out of it", async () => {
    symlinkSync(join(outer, "outside-dir"), join(rootDir, "escape"));
    expect(await code(resolveAllowedCwd([rootDir], join(rootDir, "escape")))).toBe("HOST_CWD_NOT_ALLOWED");
  });

  it("allows nothing when the list is empty", async () => {
    expect(await code(resolveAllowedCwd([], rootDir))).toBe("HOST_CWD_NOT_ALLOWED");
  });
});

function lstatOrNull(p: string): ReturnType<typeof lstatSync> | null {
  try {
    return lstatSync(p);
  } catch {
    return null;
  }
}
