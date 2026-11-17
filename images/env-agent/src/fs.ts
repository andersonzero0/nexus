import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, readlink, realpath, rmdir, unlink, type FileHandle } from "node:fs/promises";
import { sep } from "node:path";
import {
  FS_MAX_LIST_ENTRIES,
  FsDeleteRequestSchema,
  FsListRequestSchema,
  FsReadRequestSchema,
  FsWriteRequestSchema,
  type FsListResult,
  type FsReadResult,
  type FsWriteResult,
} from "@nexus/contracts";
import { HttpError } from "./errors.js";

/**
 * Filesystem confined to the workspace root (contracts/environment-runtime.md §B, resource-adapters.md "Path
 * confinement algorithm"). The caller (the agent) controls every path, so nothing is trusted:
 *  1. the path is relative, has no NUL byte and no `..` segment (checked lexically);
 *  2. no existing component below the root may be a symlink (checked with `lstat`, so a link cannot be followed in or out);
 *  3. the final component is opened with `O_NOFOLLOW`, and the opened descriptor's real location
 *     (`/proc/self/fd/<fd>`) must still be inside the root, which closes the window between steps 2 and 3.
 */
const OUTSIDE = (message: string): HttpError => new HttpError(403, "PATH_OUTSIDE_ROOT", message);

export class Workspace {
  private rootReal: string | undefined;

  constructor(private readonly root: string) {}

  /** The canonical root, created on first use. */
  async realRoot(): Promise<string> {
    if (this.rootReal) return this.rootReal;
    await mkdir(this.root, { recursive: true, mode: 0o755 });
    this.rootReal = await realpath(this.root);
    return this.rootReal;
  }

  /** Lexical check only; throws for anything that could leave the root. Returns the path segments below it. */
  static segments(raw: string): string[] {
    if (raw.includes("\0")) throw OUTSIDE("path contains a NUL byte");
    if (raw.startsWith("/") || /^[a-zA-Z]:/.test(raw)) throw OUTSIDE("absolute paths are not allowed; use a path relative to the workspace");
    const parts = raw.split("/").filter((s) => s !== "" && s !== ".");
    if (parts.includes("..")) throw OUTSIDE("`..` is not allowed in a path");
    if (parts.some((p) => p.length > 255)) throw new HttpError(400, "INVALID_PATH", "a path segment is too long");
    return parts;
  }

  /** Rejects a path whose already-existing components include a symlink; returns whether the full path exists. */
  private async walk(real: string, parts: readonly string[], allowFinalLink: boolean): Promise<boolean> {
    let cur = real;
    for (let i = 0; i < parts.length; i++) {
      cur = `${cur}${sep}${parts[i] ?? ""}`;
      let st;
      try {
        st = await lstat(cur);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return false;
        throw e;
      }
      const last = i === parts.length - 1;
      if (st.isSymbolicLink() && !(last && allowFinalLink)) throw OUTSIDE("symbolic links are not followed inside the workspace");
      if (!last && !st.isDirectory()) throw new HttpError(409, "NOT_A_DIRECTORY", "a parent of this path is not a directory");
    }
    return true;
  }

  private async confirmInside(fd: FileHandle, real: string): Promise<void> {
    let actual: string;
    try {
      actual = await readlink(`/proc/self/fd/${String(fd.fd)}`);
    } catch {
      throw OUTSIDE("could not verify the location of the opened file");
    }
    if (actual !== real && !actual.startsWith(`${real}${sep}`)) {
      await fd.close().catch(() => undefined);
      throw OUTSIDE("the path resolves outside the workspace");
    }
  }

  private async openChecked(real: string, parts: readonly string[], flags: number, mode?: number): Promise<FileHandle> {
    const target = parts.length === 0 ? real : `${real}${sep}${parts.join(sep)}`;
    let fd: FileHandle;
    try {
      fd = await open(target, flags | constants.O_NOFOLLOW | constants.O_NONBLOCK, mode);
    } catch (e) {
      throw mapFsError(e);
    }
    await this.confirmInside(fd, real);
    return fd;
  }

  async list(raw: unknown): Promise<FsListResult> {
    const { path } = FsListRequestSchema.parse(raw ?? {});
    const real = await this.realRoot();
    const parts = Workspace.segments(path);
    await this.walk(real, parts, false);
    const fd = await this.openChecked(real, parts, constants.O_RDONLY | constants.O_DIRECTORY);
    try {
      const dir = parts.length === 0 ? real : `${real}${sep}${parts.join(sep)}`;
      const names = (await readdir(dir)).sort();
      const entries: FsListResult["entries"] = [];
      for (const name of names.slice(0, FS_MAX_LIST_ENTRIES)) {
        try {
          const st = await lstat(`${dir}${sep}${name}`);
          entries.push({ name, kind: st.isSymbolicLink() ? "symlink" : st.isDirectory() ? "directory" : st.isFile() ? "file" : "other", size: st.isFile() ? st.size : 0, mtime: st.mtime.toISOString() });
        } catch {
          // the entry vanished between readdir and lstat
        }
      }
      return { entries, truncated: names.length > FS_MAX_LIST_ENTRIES };
    } finally {
      await fd.close().catch(() => undefined);
    }
  }

  async read(raw: unknown): Promise<FsReadResult> {
    const req = FsReadRequestSchema.parse(raw);
    const real = await this.realRoot();
    const parts = Workspace.segments(req.path);
    if (parts.length === 0) throw new HttpError(400, "INVALID_PATH", "a file path is required");
    await this.walk(real, parts, false);
    const fd = await this.openChecked(real, parts, constants.O_RDONLY);
    try {
      const st = await fd.stat();
      if (!st.isFile()) throw new HttpError(400, "NOT_A_FILE", "the path is not a regular file");
      const want = Math.min(req.maxBytes, st.size);
      const buf = Buffer.alloc(want);
      const { bytesRead } = await fd.read(buf, 0, want, 0);
      const data = buf.subarray(0, bytesRead);
      const text = decodeUtf8(data);
      return text === undefined
        ? { content: data.toString("base64"), encoding: "base64", size: st.size, truncated: st.size > bytesRead }
        : { content: text, encoding: "utf8", size: st.size, truncated: st.size > bytesRead };
    } finally {
      await fd.close().catch(() => undefined);
    }
  }

  async write(raw: unknown): Promise<FsWriteResult> {
    const req = FsWriteRequestSchema.parse(raw);
    const real = await this.realRoot();
    const parts = Workspace.segments(req.path);
    if (parts.length === 0) throw new HttpError(400, "INVALID_PATH", "a file path is required");
    const data = req.encoding === "base64" ? Buffer.from(req.content, "base64") : Buffer.from(req.content, "utf8");
    // Parents are created one level at a time, each verified not to be a link, so a symlinked directory is never traversed.
    await this.walk(real, parts, false);
    let dir = real;
    for (const p of parts.slice(0, -1)) {
      dir = `${dir}${sep}${p}`;
      try {
        await mkdir(dir, { mode: 0o755 });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw mapFsError(e);
      }
      const st = await lstat(dir);
      if (st.isSymbolicLink() || !st.isDirectory()) throw OUTSIDE("symbolic links are not followed inside the workspace");
    }
    const flags = constants.O_WRONLY | constants.O_CREAT | (req.mode === "create" ? constants.O_EXCL : 0);
    const fd = await this.openChecked(real, parts, flags, 0o644);
    try {
      const st = await fd.stat();
      if (!st.isFile()) throw new HttpError(400, "NOT_A_FILE", "the path is not a regular file");
      await fd.truncate(0);
      await fd.write(data, 0, data.length, 0);
      return { bytesWritten: data.length };
    } finally {
      await fd.close().catch(() => undefined);
    }
  }

  /** Deletes a file, a symlink (the link itself, never its target) or an empty directory. Never recursive. */
  async delete(raw: unknown): Promise<void> {
    const { path } = FsDeleteRequestSchema.parse(raw);
    const real = await this.realRoot();
    const parts = Workspace.segments(path);
    if (parts.length === 0) throw new HttpError(400, "INVALID_PATH", "the workspace root cannot be deleted");
    const exists = await this.walk(real, parts, true);
    if (!exists) throw new HttpError(404, "NOT_FOUND", "no such file");
    const parent = parts.length === 1 ? real : `${real}${sep}${parts.slice(0, -1).join(sep)}`;
    const fd = await this.openChecked(real, parts.slice(0, -1), constants.O_RDONLY | constants.O_DIRECTORY);
    try {
      const target = `${parent}${sep}${parts[parts.length - 1] ?? ""}`;
      const st = await lstat(target);
      try {
        if (st.isDirectory()) await rmdir(target);
        else await unlink(target);
      } catch (e) {
        throw mapFsError(e);
      }
    } finally {
      await fd.close().catch(() => undefined);
    }
  }

  /** Resolves a working directory for a command; same confinement as the file operations. Returns an absolute path inside the root. */
  async resolveDirectory(rel: string): Promise<string> {
    const real = await this.realRoot();
    const parts = Workspace.segments(rel);
    await this.walk(real, parts, false);
    const fd = await this.openChecked(real, parts, constants.O_RDONLY | constants.O_DIRECTORY);
    await fd.close().catch(() => undefined);
    return parts.length === 0 ? real : `${real}${sep}${parts.join(sep)}`;
  }
}

function decodeUtf8(data: Buffer): string | undefined {
  if (data.includes(0)) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return undefined;
  }
}

function mapFsError(e: unknown): HttpError {
  if (e instanceof HttpError) return e;
  switch ((e as NodeJS.ErrnoException).code) {
    case "ENOENT":
      return new HttpError(404, "NOT_FOUND", "no such file or directory");
    case "ELOOP":
      return OUTSIDE("symbolic links are not followed inside the workspace");
    case "EEXIST":
      return new HttpError(409, "ALREADY_EXISTS", "the file already exists");
    case "ENOTDIR":
      return new HttpError(409, "NOT_A_DIRECTORY", "a parent of this path is not a directory");
    case "EISDIR":
      return new HttpError(400, "NOT_A_FILE", "the path is a directory");
    case "ENOTEMPTY":
      return new HttpError(409, "DIRECTORY_NOT_EMPTY", "the directory is not empty");
    case "EACCES":
    case "EPERM":
      return new HttpError(403, "PERMISSION_DENIED", "permission denied");
    case "ENOSPC":
      return new HttpError(507, "NO_SPACE", "no space left on the environment volume");
    default:
      return new HttpError(500, "FS_ERROR", "filesystem error");
  }
}
