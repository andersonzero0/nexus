export class ClockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClockError";
  }
}

/** `clock.now`: ISO timestamp plus a human-readable rendering in the requested IANA timezone (default UTC). */
export function clockNow(input: { timezone?: string }, now: Date = new Date()): { iso: string; timezone: string; local: string } {
  const timezone = input.timezone ?? "UTC";
  try {
    const local = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, dateStyle: "full", timeStyle: "long" }).format(now);
    return { iso: now.toISOString(), timezone, local };
  } catch {
    throw new ClockError(`Unknown timezone "${timezone}"`);
  }
}
