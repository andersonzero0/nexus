import type { BridgeCapability } from "@nexus/contracts";
import { ConfinedRoot, ConfinementError } from "@nexus/domain";
import { BridgeError } from "../errors.js";

export type FolderCapability = Extract<BridgeCapability, { type: "host_filesystem" }>;

/**
 * Opens the folder a capability names. The path recorded when the user enabled it is canonical, so a root that now
 * resolves anywhere else (replaced by a symlink) is refused. Every call goes through here: the bridge never caches a root.
 */
export async function openFolder(cap: FolderCapability): Promise<ConfinedRoot> {
  try {
    return await ConfinedRoot.open(cap.config.root, cap.config.root);
  } catch (e) {
    if (e instanceof ConfinementError) throw new BridgeError(e.code, e.message);
    throw e;
  }
}
