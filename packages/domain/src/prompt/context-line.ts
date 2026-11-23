export interface ContextLineInput {
  readonly now: Date;
  /** IANA timezone name (profile, else host). */
  readonly timezone: string;
  readonly addressAs?: string | null | undefined;
  readonly language?: string | null | undefined;
  readonly units?: "metric" | "imperial" | null | undefined;
}

/** Layer-1 context line (contracts/prompt-layers.md §3). Pure: "now" is passed in; never a time of day. */
export function renderContextLine(i: ContextLineInput): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: i.timezone, weekday: "long", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(i.now);
  const get = (t: string): string => parts.find((p) => p.type === t)?.value ?? "";
  let line = `Today: ${get("weekday")}, ${get("year")}-${get("month")}-${get("day")} (${i.timezone}).`;
  if (i.addressAs) line += ` Address the owner as "${i.addressAs}".`;
  if (i.language) line += ` Owner's preferred language: ${i.language}.`;
  if (i.units) line += ` Units: ${i.units}.`;
  return line;
}
