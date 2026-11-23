import { isNameRejection, PERMISSION_DENIAL_CODES } from "../prompt/reminder.js";

/** Spec 004, R19: the per-run quality signals, derived from the code of a gateway response. */
export const NAME_REJECTION_CODES: readonly string[] = ["TOOL_UNKNOWN", "TOOL_NOT_OFFERED", "RESOURCE_UNKNOWN", "RESOURCE_AMBIGUOUS", "MEMORY_ITEM_UNKNOWN", "OUTPUT_REF_UNKNOWN"];
export { PERMISSION_DENIAL_CODES };

export type SignalStatus = "succeeded" | "failed" | "denied";

export interface CallSignals {
  readonly nameRejection: boolean;
  readonly permissionDenial: boolean;
}

/** What one tool response says about the run's quality: a name slip, a permission denial, both false for a success. */
export function signalsOf(status: SignalStatus, code: string | null | undefined): CallSignals {
  return {
    nameRejection: isNameRejection(status, code),
    permissionDenial: status === "denied" && code !== undefined && code !== null && PERMISSION_DENIAL_CODES.has(code),
  };
}
