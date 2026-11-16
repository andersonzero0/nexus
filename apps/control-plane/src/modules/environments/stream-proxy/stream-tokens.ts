import { randomBytes, timingSafeEqual } from "node:crypto";
import type { StreamMode } from "@nexus/contracts";

const FIRST_USE_TTL_MS = 60_000;
const ACTIVE_TTL_MS = 5 * 60_000;

interface Entry {
  readonly token: string;
  readonly environmentId: string;
  readonly ownerId: string;
  readonly sessionId: string;
  readonly mode: StreamMode;
  expiresAt: number;
  used: boolean;
}

/**
 * Short-lived stream tokens (FR-049). A token is bound to the user's login session, one environment and one mode, so a
 * leaked URL or cookie from another session/environment/mode is useless. It must be used within a minute; once used it
 * stays valid while the stream is active (sliding 5 minutes). Held in memory: a control-plane restart ends streams.
 */
export class StreamTokenStore {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly now: () => number = Date.now) {}

  issue(input: { environmentId: string; ownerId: string; sessionId: string; mode: StreamMode }): { token: string; expiresAt: Date } {
    this.sweep();
    const token = randomBytes(24).toString("base64url");
    const expiresAt = this.now() + FIRST_USE_TTL_MS;
    this.entries.set(token, { token, ...input, expiresAt, used: false });
    return { token, expiresAt: new Date(expiresAt) };
  }

  /** Returns the entry when the presented token matches this session/environment/mode and is live; extends it on use. */
  verify(presented: string | undefined, expected: { environmentId: string; sessionId: string; mode: StreamMode }): { ownerId: string } | undefined {
    if (!presented) return undefined;
    const entry = this.entries.get(presented);
    if (!entry) return undefined;
    // The map lookup is by the secret itself; this keeps the comparison constant-time for the equal-length case too.
    const a = Buffer.from(entry.token);
    const b = Buffer.from(presented);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return undefined;
    if (this.now() > entry.expiresAt) {
      this.entries.delete(presented);
      return undefined;
    }
    if (entry.environmentId !== expected.environmentId || entry.sessionId !== expected.sessionId || entry.mode !== expected.mode) return undefined;
    entry.used = true;
    entry.expiresAt = Math.max(entry.expiresAt, this.now() + ACTIVE_TTL_MS);
    return { ownerId: entry.ownerId };
  }

  revoke(environmentId: string, mode?: StreamMode): number {
    let n = 0;
    for (const [k, e] of this.entries) {
      if (e.environmentId === environmentId && (mode === undefined || e.mode === mode)) {
        this.entries.delete(k);
        n++;
      }
    }
    return n;
  }

  private sweep(): void {
    const t = this.now();
    for (const [k, e] of this.entries) if (t > e.expiresAt) this.entries.delete(k);
  }
}
