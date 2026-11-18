import { lstat, readdir } from "node:fs/promises";
import {
  FS_MAX_LIST_ENTRIES,
  FS_MAX_WRITE_BYTES,
  BridgeFsDeleteRequestSchema,
  BridgeFsListRequestSchema,
  BridgeFsReadRequestSchema,
  BridgeFsWriteRequestSchema,
  type BridgeFsListResult,
  type BridgeFsReadResult,
  type BridgeFsWriteResult,
} from "@nexus/contracts";
import { ConfinementError, viaDescriptor } from "@nexus/domain";
import { openFolder, type FolderCapability } from "../confinement/index.js";
import { BridgeError } from "../errors.js";

/**
 * Host folder operations. Every path goes through `ConfinedRoot` (no absolute paths, `..`, NUL, escaping symlinks or hard
 * links) and every operation works on the OPENED descriptor, never on a path checked earlier (research R16, FR-032).
 */
const wrap = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (e) {
    if (e instanceof ConfinementError) throw new BridgeError(e.code, e.message);
    throw e;
  }
};

function decodeUtf8(data: Buffer): string | undefined {
  if (data.includes(0)) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return undefined;
  }
}

export async function fsList(cap: FolderCapability, raw: unknown): Promise<BridgeFsListResult> {
  const { path } = BridgeFsListRequestSchema.parse(raw ?? {});
  const root = await openFolder(cap);
  return wrap(async () => {
    const dir = await root.openDirectory(path);
    try {
      const names = (await readdir(viaDescriptor(dir.handle))).sort();
      const entries: BridgeFsListResult["entries"] = [];
      for (const name of names.slice(0, FS_MAX_LIST_ENTRIES)) {
        try {
          const st = await lstat(viaDescriptor(dir.handle, name));
          entries.push({ name, kind: st.isSymbolicLink() ? "symlink" : st.isDirectory() ? "directory" : st.isFile() ? "file" : "other", size: st.isFile() ? st.size : 0, mtime: st.mtime.toISOString() });
        } catch {
          // the entry vanished between readdir and lstat
        }
      }
      return { entries, truncated: names.length > FS_MAX_LIST_ENTRIES };
    } finally {
      await dir.handle.close().catch(() => undefined);
    }
  });
}

export async function fsRead(cap: FolderCapability, raw: unknown): Promise<BridgeFsReadResult> {
  const req = BridgeFsReadRequestSchema.parse(raw);
  const root = await openFolder(cap);
  return wrap(async () => {
    const fd = await root.openFile(req.path, "read");
    try {
      const st = await fd.stat();
      const want = Math.min(req.maxBytes, st.size);
      const buf = Buffer.alloc(want);
      const { bytesRead } = await fd.read(buf, 0, want, 0);
      const data = buf.subarray(0, bytesRead);
      const text = decodeUtf8(data);
      return text === undefined
        ? { content: data.toString("base64"), encoding: "base64" as const, size: st.size, truncated: st.size > bytesRead }
        : { content: text, encoding: "utf8" as const, size: st.size, truncated: st.size > bytesRead };
    } finally {
      await fd.close().catch(() => undefined);
    }
  });
}

const readOnly = (): BridgeError => new BridgeError("HOST_READ_ONLY", "this folder was enabled read-only");

export async function fsWrite(cap: FolderCapability, raw: unknown): Promise<BridgeFsWriteResult> {
  const req = BridgeFsWriteRequestSchema.parse(raw);
  if (cap.config.mode !== "rw") throw readOnly();
  const data = req.encoding === "base64" ? Buffer.from(req.content, "base64") : Buffer.from(req.content, "utf8");
  if (data.length > FS_MAX_WRITE_BYTES) throw new BridgeError("HOST_TOO_LARGE", "the content is too large");
  const root = await openFolder(cap);
  return wrap(async () => {
    const fd = await root.openFile(req.path, req.mode);
    try {
      await fd.truncate(0);
      await fd.write(data, 0, data.length, 0);
      return { bytesWritten: data.length };
    } finally {
      await fd.close().catch(() => undefined);
    }
  });
}

export async function fsDelete(cap: FolderCapability, raw: unknown): Promise<void> {
  const { path } = BridgeFsDeleteRequestSchema.parse(raw);
  if (cap.config.mode !== "rw") throw readOnly();
  const root = await openFolder(cap);
  await wrap(() => root.remove(path));
}
