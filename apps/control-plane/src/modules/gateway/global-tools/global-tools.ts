import { CalculatorError, evaluateExpression } from "./calculator.js";
import { ClockError, clockNow } from "./clock.js";

export class ToolExecutionError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ToolExecutionError";
  }
}

export type GlobalToolExecutor = (input: Record<string, unknown>) => Promise<string>;

/** Executors for the built-in global tools (T100). Global tools touch no resource, so they run in-process. */
export const GLOBAL_TOOL_EXECUTORS: Readonly<Record<string, GlobalToolExecutor>> = {
  "clock.now": (input) => {
    try {
      const tz = typeof input["timezone"] === "string" ? input["timezone"] : undefined;
      const r = clockNow(tz === undefined ? {} : { timezone: tz });
      return Promise.resolve(`${r.iso} (${r.timezone}: ${r.local})`);
    } catch (e) {
      if (e instanceof ClockError) return Promise.reject(new ToolExecutionError("TOOL_ERROR", e.message));
      throw e;
    }
  },
  "calculator.evaluate": (input) => {
    try {
      return Promise.resolve(String(evaluateExpression(typeof input["expression"] === "string" ? input["expression"] : "")));
    } catch (e) {
      if (e instanceof CalculatorError) return Promise.reject(new ToolExecutionError("TOOL_ERROR", e.message));
      throw e;
    }
  },
};
