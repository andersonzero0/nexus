/**
 * Safe arithmetic expression evaluator for the `calculator.evaluate` global tool (T100).
 * A hand-written recursive-descent parser over a closed grammar: numbers, + - * / % ^ **, unary +/-, parentheses,
 * a fixed set of math functions and constants. No `eval`, no `Function`, no property access, no identifiers beyond
 * the allowlists below — anything else is a CalculatorError (so injection strings are rejected, never run).
 */
export class CalculatorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CalculatorError";
  }
}

const MAX_LENGTH = 1000;
const MAX_DEPTH = 100;

const FUNCTIONS: Readonly<Record<string, { min: number; max: number; fn: (...a: number[]) => number }>> = {
  sqrt: { min: 1, max: 1, fn: (x = Number.NaN) => Math.sqrt(x) },
  abs: { min: 1, max: 1, fn: (x = Number.NaN) => Math.abs(x) },
  round: { min: 1, max: 1, fn: (x = Number.NaN) => Math.round(x) },
  floor: { min: 1, max: 1, fn: (x = Number.NaN) => Math.floor(x) },
  ceil: { min: 1, max: 1, fn: (x = Number.NaN) => Math.ceil(x) },
  ln: { min: 1, max: 1, fn: (x = Number.NaN) => Math.log(x) },
  log10: { min: 1, max: 1, fn: (x = Number.NaN) => Math.log10(x) },
  min: { min: 1, max: 20, fn: (...a) => Math.min(...a) },
  max: { min: 1, max: 20, fn: (...a) => Math.max(...a) },
};
const CONSTANTS: Readonly<Record<string, number>> = { pi: Math.PI, e: Math.E };

type Token = { t: "num"; v: number } | { t: "id"; v: string } | { t: "op"; v: string };

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src.charAt(i);
    if (c === " " || c === "\t" || c === "\n" || c === "\r") {
      i++;
    } else if (/[0-9.]/.test(c)) {
      const m = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i));
      if (!m) throw new CalculatorError(`Invalid number at position ${String(i)}`);
      out.push({ t: "num", v: Number(m[0]) });
      i += m[0].length;
    } else if (/[A-Za-z]/.test(c)) {
      const m = /^[A-Za-z][A-Za-z0-9]*/.exec(src.slice(i));
      out.push({ t: "id", v: (m?.[0] ?? c).toLowerCase() });
      i += m?.[0].length ?? 1;
    } else if (c === "*" && src.charAt(i + 1) === "*") {
      out.push({ t: "op", v: "^" });
      i += 2;
    } else if ("+-*/%^(),".includes(c)) {
      out.push({ t: "op", v: c });
      i++;
    } else {
      throw new CalculatorError(`Unexpected character "${c}" at position ${String(i)}`);
    }
  }
  return out;
}

class Parser {
  private pos = 0;
  private depth = 0;
  constructor(private readonly tokens: Token[]) {}

  parse(): number {
    if (this.tokens.length === 0) throw new CalculatorError("Empty expression");
    const v = this.expr();
    if (this.pos < this.tokens.length) throw new CalculatorError("Unexpected token after expression");
    return v;
  }

  private peekOp(...ops: string[]): string | undefined {
    const t = this.tokens[this.pos];
    return t?.t === "op" && ops.includes(t.v) ? t.v : undefined;
  }

  private expect(op: string): void {
    if (this.peekOp(op) === undefined) throw new CalculatorError(`Expected "${op}"`);
    this.pos++;
  }

  private enter(): void {
    if (++this.depth > MAX_DEPTH) throw new CalculatorError("Expression is nested too deeply");
  }

  private expr(): number {
    this.enter();
    let v = this.term();
    for (let op = this.peekOp("+", "-"); op !== undefined; op = this.peekOp("+", "-")) {
      this.pos++;
      const r = this.term();
      v = op === "+" ? v + r : v - r;
    }
    this.depth--;
    return v;
  }

  private term(): number {
    let v = this.unary();
    for (let op = this.peekOp("*", "/", "%"); op !== undefined; op = this.peekOp("*", "/", "%")) {
      this.pos++;
      const r = this.unary();
      if ((op === "/" || op === "%") && r === 0) throw new CalculatorError("Division by zero");
      v = op === "*" ? v * r : op === "/" ? v / r : v % r;
    }
    return v;
  }

  private unary(): number {
    const op = this.peekOp("+", "-");
    if (op !== undefined) {
      this.pos++;
      this.enter();
      const v = this.unary();
      this.depth--;
      return op === "-" ? -v : v;
    }
    return this.power();
  }

  /** `^` is right-associative and binds tighter than unary minus on its left operand. */
  private power(): number {
    const base = this.primary();
    if (this.peekOp("^") !== undefined) {
      this.pos++;
      this.enter();
      const exp = this.unary();
      this.depth--;
      const v = base ** exp;
      if (!Number.isFinite(v)) throw new CalculatorError("Result is not a finite number");
      return v;
    }
    return base;
  }

  private primary(): number {
    const t = this.tokens[this.pos];
    if (!t) throw new CalculatorError("Unexpected end of expression");
    if (t.t === "num") {
      this.pos++;
      return t.v;
    }
    if (t.t === "id") {
      this.pos++;
      if (this.peekOp("(") !== undefined) {
        const def = Object.hasOwn(FUNCTIONS, t.v) ? FUNCTIONS[t.v] : undefined;
        if (!def) throw new CalculatorError(`Unknown function "${t.v}"`);
        this.pos++;
        const args: number[] = [];
        if (this.peekOp(")") === undefined) {
          args.push(this.expr());
          while (this.peekOp(",") !== undefined) {
            this.pos++;
            args.push(this.expr());
          }
        }
        this.expect(")");
        if (args.length < def.min || args.length > def.max) throw new CalculatorError(`Function "${t.v}" takes ${String(def.min)}${def.max === def.min ? "" : `–${String(def.max)}`} argument(s)`);
        return def.fn(...args);
      }
      if (Object.hasOwn(CONSTANTS, t.v)) return CONSTANTS[t.v] as number;
      throw new CalculatorError(`Unknown name "${t.v}"`);
    }
    if (t.v === "(") {
      this.pos++;
      const v = this.expr();
      this.expect(")");
      return v;
    }
    throw new CalculatorError(`Unexpected "${t.v}"`);
  }
}

export function evaluateExpression(expression: string): number {
  if (expression.length > MAX_LENGTH) throw new CalculatorError(`Expression longer than ${String(MAX_LENGTH)} characters`);
  const value = new Parser(tokenize(expression)).parse();
  if (!Number.isFinite(value)) throw new CalculatorError("Result is not a finite number");
  return value;
}
