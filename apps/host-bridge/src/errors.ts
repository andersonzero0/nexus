import type { HostBridgeErrorCode } from "@nexus/contracts";
import { ConfinementError } from "@nexus/domain";

/** HTTP status per stable code (contracts/resource-adapters.md "Host Bridge API"). */
const STATUS: Readonly<Record<string, number>> = {
  HOST_PATH_OUTSIDE_ROOT: 403,
  HOST_SYMLINK_ESCAPE: 403,
  HOST_COMMAND_NOT_ALLOWED: 403,
  HOST_CWD_NOT_ALLOWED: 403,
  HOST_CAPABILITY_DISABLED: 403,
  HOST_READ_ONLY: 403,
  HOST_INVALID_PATH: 400,
  HOST_NOT_FOUND: 404,
  HOST_ALREADY_EXISTS: 409,
  HOST_NOT_A_FILE: 400,
  HOST_NOT_A_DIRECTORY: 409,
  HOST_NOT_EMPTY: 409,
  HOST_TOO_LARGE: 413,
  HOST_TIMEOUT: 504,
  HOST_IO_ERROR: 500,
  HOST_COMMAND_FAILED_TO_START: 422,
  VALIDATION_FAILED: 400,
  UNAUTHORIZED: 401,
  NOT_FOUND: 404,
  INTERNAL: 500,
};

/** Typed failure rendered as `{ error: { code, message } }`. */
export class BridgeError extends Error {
  readonly status: number;
  constructor(
    readonly code: HostBridgeErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "BridgeError";
    this.status = STATUS[code] ?? 500;
  }
}

/** Confinement failures carry the same stable codes the bridge answers with. */
export const fromConfinement = (e: unknown): never => {
  if (e instanceof ConfinementError) throw new BridgeError(e.code, e.message);
  throw e;
};
