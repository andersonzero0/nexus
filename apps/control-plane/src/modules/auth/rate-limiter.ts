/** Sliding-window limiter for failed logins. NEXUS has a single local user, so one global key is enough. */
export class FailureRateLimiter {
  private failures: number[] = [];

  constructor(
    private readonly maxFailures: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Seconds until another attempt is allowed, or 0 when allowed. */
  retryAfterS(): number {
    this.prune();
    if (this.failures.length < this.maxFailures) return 0;
    const oldest = this.failures[0] ?? this.now();
    return Math.max(1, Math.ceil((oldest + this.windowMs - this.now()) / 1000));
  }

  recordFailure(): void {
    this.failures.push(this.now());
  }

  reset(): void {
    this.failures = [];
  }

  private prune(): void {
    const cutoff = this.now() - this.windowMs;
    this.failures = this.failures.filter((t) => t > cutoff);
  }
}
