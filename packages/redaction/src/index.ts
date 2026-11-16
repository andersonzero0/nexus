/**
 * Secret registry + pattern redactor (research R12; constitution Principle I).
 *
 * Every persisted or displayed string passes through a Redactor. Two mechanisms:
 *  1. Registry: exact secrets (decrypted provider keys, env-agent tokens, ...) are replaced wherever they
 *     appear, including their JSON-escaped and URL-encoded forms.
 *  2. Patterns: well-known credential shapes (bearer tokens, API keys, `password=...`) are replaced even
 *     when the secret was never registered.
 */

export const REDACTED = "[REDACTED]";

/** Registrations shorter than this are ignored: redacting 2-char strings would shred ordinary text. */
export const MIN_SECRET_LENGTH = 6;

const MAX_DEPTH = 64;

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

interface PatternRule {
  readonly re: RegExp;
  /** Replacement; `$1` style groups preserve the non-secret prefix. */
  readonly replacement: string;
}

const PATTERN_RULES: readonly PatternRule[] = [
  { re: /(\bBearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, replacement: `$1${REDACTED}` },
  { re: /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:)[^\s@/]+(@)/gi, replacement: `$1${REDACTED}$2` },
  { re: /\bsk-ant-[A-Za-z0-9_-]{10,}/g, replacement: REDACTED },
  { re: /\bsk-[A-Za-z0-9_-]{20,}/g, replacement: REDACTED },
  { re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}/g, replacement: REDACTED },
  { re: /\bAKIA[0-9A-Z]{16}\b/g, replacement: REDACTED },
  {
    re: /(["']?(?:api[_-]?key|secret|token|passphrase|password|passwd|authorization)["']?\s*[:=]\s*["']?)([^\s"',;&}]{8,})/gi,
    replacement: `$1${REDACTED}`,
  },
];

export interface SecretHandle {
  readonly id: number;
}

export class Redactor {
  private nextId = 1;
  private readonly secrets = new Map<number, readonly string[]>();
  private compiled: RegExp | null = null;
  private dirty = false;

  /** Registers a secret (and its encoded variants). Returns a handle for `unregister`. */
  register(secret: string): SecretHandle {
    const handle: SecretHandle = { id: this.nextId++ };
    if (secret.length < MIN_SECRET_LENGTH) return handle;
    const variants = new Set<string>([secret]);
    const jsonEscaped = JSON.stringify(secret).slice(1, -1);
    variants.add(jsonEscaped);
    variants.add(encodeURIComponent(secret));
    variants.add(Buffer.from(secret, "utf8").toString("base64"));
    this.secrets.set(handle.id, [...variants].filter((v) => v.length >= MIN_SECRET_LENGTH));
    this.dirty = true;
    return handle;
  }

  unregister(handle: SecretHandle): void {
    if (this.secrets.delete(handle.id)) this.dirty = true;
  }

  /** Redacts a string. */
  redact(input: string): string {
    let out = input;
    const re = this.registryRegExp();
    if (re) out = out.replace(re, REDACTED);
    for (const rule of PATTERN_RULES) out = out.replace(rule.re, rule.replacement);
    return out;
  }

  /** Redacts every string (values and object keys) in a JSON-like structure. Returns a copy. */
  redactDeep(value: unknown): unknown {
    return this.walk(value, new WeakMap<object, unknown>(), 0);
  }

  private walk(value: unknown, seen: WeakMap<object, unknown>, depth: number): unknown {
    if (typeof value === "string") return this.redact(value);
    if (value === null || typeof value !== "object") return value;
    if (depth > MAX_DEPTH) return REDACTED;
    if (seen.has(value)) return seen.get(value);

    if (value instanceof Error) {
      const copy: Record<string, unknown> = { name: value.name, message: this.redact(value.message) };
      if (value.stack !== undefined) copy["stack"] = this.redact(value.stack);
      seen.set(value, copy);
      return copy;
    }
    if (Array.isArray(value)) {
      const arr: unknown[] = [];
      seen.set(value, arr);
      for (const item of value) arr.push(this.walk(item, seen, depth + 1));
      return arr;
    }
    if (value instanceof Date) return value.toISOString();
    if (value instanceof Uint8Array) return value;

    const obj: Record<string, unknown> = {};
    seen.set(value, obj);
    for (const [k, v] of Object.entries(value)) {
      obj[this.redact(k)] = this.walk(v, seen, depth + 1);
    }
    return obj;
  }

  private registryRegExp(): RegExp | null {
    if (this.dirty) {
      const all = [...this.secrets.values()].flat();
      // Longest first so an overlapping longer secret is replaced whole.
      all.sort((a, b) => b.length - a.length);
      this.compiled = all.length > 0 ? new RegExp([...new Set(all)].map(escapeRegExp).join("|"), "g") : null;
      this.dirty = false;
    }
    return this.compiled;
  }
}

/** Process-wide default instance; services may also construct their own. */
export const defaultRedactor = new Redactor();
