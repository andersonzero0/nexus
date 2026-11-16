import { describe, expect, it } from "vitest";
import { CalculatorError, evaluateExpression } from "../../src/modules/gateway/global-tools/calculator.js";

describe("calculator.evaluate safe math parser", () => {
  it.each([
    ["1 + 2 * 3", 7],
    ["(1 + 2) * 3", 9],
    ["0.17 * 2340", 397.8],
    ["2 ^ 10", 1024],
    ["2 ** 3 ** 2", 512],
    ["-3 + +5", 2],
    ["10 % 4", 2],
    ["7 / 2", 3.5],
    ["1e3 + 1", 1001],
    ["sqrt(16) + abs(-2)", 6],
    ["max(1, 5, 3) - min(4, 2)", 3],
    ["round(2.5) + floor(2.9) + ceil(2.1)", 8],
    ["pi * 2", Math.PI * 2],
    [" 2 *  ( 3 + 4 ) ", 14],
  ])("evaluates %s = %s", (expr, expected) => {
    expect(evaluateExpression(expr)).toBeCloseTo(expected, 9);
  });

  it.each([
    "process.exit(1)",
    'constructor.constructor("return 1")()',
    "1; 2",
    "require('fs')",
    "__proto__",
    "globalThis",
    "eval('1')",
    "`${1}`",
    '"a" + 1',
    "1 +",
    "(1 + 2",
    "1 + 2)",
    "foo(1)",
    "sqrt()",
    "sqrt(1, 2)",
    "1 / 0",
    "0 / 0",
    "10 ^ 400",
    "9 ^ 9 ^ 9 ^ 9",
    "",
    "   ",
    "toString",
    "1 2",
    "a = 1",
    "1 & 2",
    "[1]",
    "{}",
  ])("rejects %j without evaluating it", (expr) => {
    expect(() => evaluateExpression(expr)).toThrowError(CalculatorError);
  });

  it("rejects over-long input and excessive nesting", () => {
    expect(() => evaluateExpression("1+".repeat(600) + "1")).toThrowError(CalculatorError);
    expect(() => evaluateExpression("(".repeat(200) + "1" + ")".repeat(200))).toThrowError(CalculatorError);
  });

  it("never touches the global object or prototype chain", () => {
    expect(() => evaluateExpression("constructor")).toThrowError(CalculatorError);
    expect(() => evaluateExpression("hasOwnProperty(1)")).toThrowError(CalculatorError);
  });
});
