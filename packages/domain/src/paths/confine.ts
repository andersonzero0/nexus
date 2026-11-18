import { constants } from "node:fs";
import { lstat, mkdir, open, readlink, realpath, rmdir, stat, unlink, type FileHandle } from "node:fs/promises";
import { isAbsolute, join, normalize, sep } from "node:path";

/**
 * Path confinement for host folders (FR-032, contracts/resource-adapters.md "Path confinement algorithm", research R16).
 *
 * The caller (an agent) controls every path, so nothing it names is trusted:
 *  1. `normalizeRelativePath`: reject absolute paths, drive letters, backslashes, NUL bytes and `..` (lexical).
 *  2. Every directory component is opened RELATIVE TO THE PREVIOUS DIRECTORY'S DESCRIPTOR (`/proc/self/fd/<n>/<name>`) with
 *     `O_NOFOLLOW`, so a component swapped for a symlink after a check cannot redirect the walk; a symlink component is
 *     resolved with `realpath` and accepted only when the result is `root` or under `root + sep`.
 *  3. The final component is opened with `O_NOFOLLOW` (reads resolve an in-root link first; writes never follow links).
 *  4. The OPENED descriptor's real location (`readlink(/proc/self/fd/<fd>)`) must still be inside the root — this closes
 *     the window between the checks and the open — and a regular file with more than one link (a hard link that may
 *     point at data outside the root) is refused.
 * Linux only (`/proc`); when the kernel cannot tell where a descriptor lives the operation fails closed.
 */

export type ConfinementCode =
  | "HOST_PATH_OUTSIDE_ROOT"
  | "HOST_SYMLINK_ESCAPE"
  | "HOST_CWD_NOT_ALLOWED"
  | "HOST_INVALID_PATH"
  | "HOST_NOT_FOUND"
  | "HOST_NOT_A_FILE"
  | "HOST_NOT_A_DIRECTORY"
  | "HOST_ALREADY_EXISTS"
  | "HOST_NOT_EMPTY"
  | "HOST_IO_ERROR";

export class ConfinementError extends Error {
  constructor(
    readonly code: ConfinementCode,
    message: string,
  ) {
    super(message);
    this.name = "ConfinementError";
  }
}

const outside = (message: string): ConfinementError => new ConfinementError("HOST_PATH_OUTSIDE_ROOT", message);
const escape = (message: string): ConfinementError => new ConfinementError("HOST_SYMLINK_ESCAPE", message);

const MAX_SEGMENT = 255;

/** Lexical check only: the segments of a relative path, or a `HOST_PATH_OUTSIDE_ROOT` error for anything that could leave the root. */
export function normalizeRelativePath(raw: string): string[] {
  if (typeof raw !== "string") throw outside("the path must be text");
  if (raw.includes("\0")) throw outside("the path contains a NUL byte");
  if (raw.startsWith("/") || /^[a-zA-Z]:/.test(raw) || raw.includes("\\")) throw outside("absolute paths are not allowed; use a path relative to the folder");
  const parts = raw.split("/").filter((s) => s !== "" && s !== ".");
  if (parts.includes("..")) throw outside("`..` is not allowed in a path");
  if (parts.some((p) => p.length > MAX_SEGMENT)) throw new ConfinementError("HOST_INVALID_PATH", "a path segment is too long");
  return parts;
}

/** `candidate == root || candidate startsWith root + sep` after normalizing (so `/srv/share-evil` is not inside `/srv/share`). */
export function isInsideRoot(root: string, candidate: string): boolean {
  const c = normalize(candidate);
  if (root === sep) return c.startsWith(sep);
  return c === root || c.startsWith(`${root}${sep}`);
}

/** Where the kernel says an open descriptor lives. Fails closed when `/proc` cannot answer. */
export async function descriptorPath(fd: FileHandle): Promise<string> {
  try {
    return await readlink(`/proc/self/fd/${String(fd.fd)}`);
  } catch {
    throw new ConfinementError("HOST_IO_ERROR", "could not verify the location of the opened file");
  }
}

/** The re-check after open: the descriptor must live inside `root`. Returns its real path. */
export async function verifyDescriptorInside(fd: FileHandle, root: string): Promise<string> {
  const actual = await descriptorPath(fd);
  if (actual.endsWith(" (deleted)")) throw new ConfinementError("HOST_NOT_FOUND", "the file was removed while it was being opened");
  if (!isInsideRoot(root, actual)) throw escape("the path resolves outside the enabled folder");
  return actual;
}

/** A path that goes through an open directory's descriptor, so the directory cannot be swapped underneath the operation. */
export const viaDescriptor = (dir: FileHandle, name?: string): string => `/proc/self/fd/${String(dir.fd)}${name === undefined ? "" : `/${name}`}`;

function mapErrno(e: unknown): ConfinementError {
  if (e instanceof ConfinementError) return e;
  switch ((e as NodeJS.ErrnoException).code) {
    case "ENOENT":
      return new ConfinementError("HOST_NOT_FOUND", "no such file or directory");
    case "ELOOP":
      return escape("symbolic links that leave the enabled folder are not followed");
    case "EEXIST":
      return new ConfinementError("HOST_ALREADY_EXISTS", "the file already exists");
    case "ENOTDIR":
      return new ConfinementError("HOST_NOT_A_DIRECTORY", "a parent of this path is not a directory");
    case "EISDIR":
    case "ENXIO":
      return new ConfinementError("HOST_NOT_A_FILE", "the path is not a regular file");
    case "ENOTEMPTY":
      return new ConfinementError("HOST_NOT_EMPTY", "the directory is not empty");
    case "EACCES":
    case "EPERM":
    case "EROFS":
      return new ConfinementError("HOST_IO_ERROR", "permission denied by the operating system");
    case "ENOSPC":
      return new ConfinementError("HOST_IO_ERROR", "no space left on the device");
    default:
      return new ConfinementError("HOST_IO_ERROR", "filesystem error");
  }
}

const errno = (e: unknown): string | undefined => (e as NodeJS.ErrnoException).code;
const NOFOLLOW_DIR = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

export type OpenMode = "read" | "overwrite" | "create";

/** An enabled folder. All operations resolve paths against `real`, the canonical location recorded when it was enabled. */
export class ConfinedRoot {
  private constructor(readonly real: string) {}

  /**
   * Canonicalizes `root` (must be an absolute directory). With `expectedCanonical`, a root that no longer resolves to that
   * exact path (replaced by a symlink after the user enabled it) is refused.
   */
  static async open(root: string, expectedCanonical?: string): Promise<ConfinedRoot> {
    if (typeof root !== "string" || root.includes("\0") || !root.startsWith("/")) throw outside("the folder must be an absolute path");
    let real: string;
    try {
      real = await realpath(root);
      if (!(await stat(real)).isDirectory()) throw new ConfinementError("HOST_NOT_A_DIRECTORY", "the folder is not a directory");
    } catch (e) {
      throw mapErrno(e);
    }
    if (expectedCanonical !== undefined && real !== expectedCanonical) throw escape("the enabled folder no longer resolves to the location it was enabled at");
    return new ConfinedRoot(real);
  }

  private async rootHandle(): Promise<FileHandle> {
    let h: FileHandle;
    try {
      h = await open(this.real, NOFOLLOW_DIR);
    } catch (e) {
      throw mapErrno(e);
    }
    const actual = await descriptorPath(h).catch(async (e: unknown) => {
      await h.close().catch(() => undefined);
      throw e;
    });
    if (actual !== this.real) {
      await h.close().catch(() => undefined);
      throw escape("the enabled folder was replaced");
    }
    return h;
  }

  /** Resolves a symlink found at `rel`: allowed only when it ends up inside the root. Returns the resolved real path. */
  private async resolveLink(rel: string, dirReal: string): Promise<string> {
    let target: string;
    try {
      target = await readlink(rel);
    } catch (e) {
      throw mapErrno(e);
    }
    const abs = isAbsolute(target) ? normalize(target) : normalize(join(dirReal, target));
    let real: string;
    try {
      real = await realpath(abs);
    } catch (e) {
      // dangling: the lexical target decides whether it was an escape attempt or just a broken link inside the folder
      if (errno(e) === "ENOENT" && !isInsideRoot(this.real, abs)) throw escape("the link points outside the enabled folder");
      throw mapErrno(e);
    }
    if (!isInsideRoot(this.real, real)) throw escape("the link points outside the enabled folder");
    return real;
  }

  /** Opens and verifies. A failure of `open` itself is rethrown RAW (errno) so callers can react to ELOOP / ENOENT. */
  private async openChecked(path: string, flags: number, mode?: number): Promise<{ handle: FileHandle; real: string }> {
    const h = await open(path, flags, mode);
    try {
      return { handle: h, real: await verifyDescriptorInside(h, this.real) };
    } catch (e) {
      await h.close().catch(() => undefined);
      throw e;
    }
  }

  private async openMapped(path: string, flags: number, mode?: number): Promise<{ handle: FileHandle; real: string }> {
    try {
      return await this.openChecked(path, flags, mode);
    } catch (e) {
      throw mapErrno(e);
    }
  }

  /** One directory step below `cur`, creating the directory when `create`. */
  private async stepDirectory(cur: FileHandle, curReal: string, part: string, create: boolean): Promise<{ handle: FileHandle; real: string }> {
    const rel = viaDescriptor(cur, part);
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.openChecked(rel, NOFOLLOW_DIR);
      } catch (e) {
        if (e instanceof ConfinementError) throw e;
        const code = errno(e);
        if (code === "ENOENT" && create && attempt === 0) {
          try {
            await mkdir(rel, { mode: 0o755 });
          } catch (m) {
            if (errno(m) !== "EEXIST") throw mapErrno(m);
          }
          continue;
        }
        if (code === "ELOOP" || code === "ENOTDIR") {
          let st;
          try {
            st = await lstat(rel);
          } catch (l) {
            throw mapErrno(l);
          }
          if (!st.isSymbolicLink()) throw new ConfinementError("HOST_NOT_A_DIRECTORY", "a parent of this path is not a directory");
          const real = await this.resolveLink(rel, curReal);
          const next = await this.openMapped(real, NOFOLLOW_DIR);
          if (next.real !== real) {
            await next.handle.close().catch(() => undefined);
            throw escape("the link target changed while it was being opened");
          }
          return next;
        }
        throw mapErrno(e);
      }
    }
  }

  /** Walks `dirParts` from the root, one descriptor at a time. The caller closes the returned handle. */
  private async descend(dirParts: readonly string[], create: boolean): Promise<{ handle: FileHandle; real: string }> {
    let cur = await this.rootHandle();
    let curReal = this.real;
    try {
      for (const part of dirParts) {
        const next = await this.stepDirectory(cur, curReal, part, create);
        await cur.close();
        cur = next.handle;
        curReal = next.real;
      }
      return { handle: cur, real: curReal };
    } catch (e) {
      await cur.close().catch(() => undefined);
      throw e;
    }
  }

  /** Opens a directory inside the root (`.` = the root itself). The caller closes `handle`. */
  async openDirectory(raw: string): Promise<{ handle: FileHandle; real: string }> {
    return this.descend(normalizeRelativePath(raw), false);
  }

  /**
   * Opens a regular file. `read` resolves an in-root symlink first; `overwrite` / `create` never follow a link, make missing parent
   * directories (inside the root), and `create` also refuses an existing file. The caller closes the handle.
   */
  async openFile(raw: string, mode: OpenMode): Promise<FileHandle> {
    const parts = normalizeRelativePath(raw);
    const name = parts.pop();
    if (name === undefined) throw new ConfinementError("HOST_NOT_A_FILE", "a file path is required");
    const dir = await this.descend(parts, mode !== "read");
    let opened: { handle: FileHandle; real: string };
    try {
      const rel = viaDescriptor(dir.handle, name);
      const flags = mode === "read" ? constants.O_RDONLY : constants.O_WRONLY | constants.O_CREAT | (mode === "create" ? constants.O_EXCL : 0);
      try {
        opened = await this.openChecked(rel, flags | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o644);
      } catch (e) {
        if (e instanceof ConfinementError) throw e;
        // read only: a link that stays inside the root is resolved, then opened without following anything
        if (mode !== "read" || errno(e) !== "ELOOP") throw mapErrno(e);
        const real = await this.resolveLink(rel, dir.real);
        opened = await this.openMapped(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        if (opened.real !== real) {
          await opened.handle.close().catch(() => undefined);
          throw escape("the link target changed while it was being opened");
        }
      }
    } finally {
      await dir.handle.close().catch(() => undefined);
    }
    try {
      const st = await opened.handle.stat();
      if (!st.isFile()) throw new ConfinementError("HOST_NOT_A_FILE", "the path is not a regular file");
      if (st.nlink > 1) throw escape("files with several hard links are not accessible (the other links may lead outside the folder)");
    } catch (e) {
      await opened.handle.close().catch(() => undefined);
      throw e;
    }
    return opened.handle;
  }

  /** Removes a file, a symlink (the link itself, never its target) or an EMPTY directory. Never recursive. */
  async remove(raw: string): Promise<void> {
    const parts = normalizeRelativePath(raw);
    const name = parts.pop();
    if (name === undefined) throw outside("the enabled folder itself cannot be removed");
    const dir = await this.descend(parts, false);
    try {
      const rel = viaDescriptor(dir.handle, name);
      let st;
      try {
        st = await lstat(rel);
        if (st.isDirectory()) await rmdir(rel);
        else await unlink(rel);
      } catch (e) {
        throw mapErrno(e);
      }
    } finally {
      await dir.handle.close().catch(() => undefined);
    }
  }
}

/**
 * The working directory of a host command: an absolute path whose real location is one of `allowed` or below it.
 * A relative path, a missing directory, a file, or a symlink leading elsewhere is `HOST_CWD_NOT_ALLOWED`.
 */
export async function resolveAllowedCwd(allowed: readonly string[], cwd: string): Promise<string> {
  const refuse = (why: string): ConfinementError => new ConfinementError("HOST_CWD_NOT_ALLOWED", `the working directory is not allowed: ${why}`);
  if (typeof cwd !== "string" || cwd === "" || cwd.includes("\0") || !cwd.startsWith("/")) throw refuse("it must be an absolute path");
  let real: string;
  try {
    real = await realpath(cwd);
    if (!(await stat(real)).isDirectory()) throw refuse("it is not a directory");
  } catch (e) {
    throw e instanceof ConfinementError ? e : refuse("it does not exist");
  }
  for (const a of allowed) {
    let ar: string;
    try {
      ar = await realpath(a);
    } catch {
      continue;
    }
    if (isInsideRoot(ar, real)) return real;
  }
  throw refuse("it is outside the directories enabled for this terminal");
}
