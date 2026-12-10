const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);

/** The title follows the hour; the line says what the agents are doing right now, in words. */
export function greeting({ hour, working, waiting }: { hour: number; working: number; waiting: number }): { title: string; line: string } {
  const title = hour >= 5 && hour < 12 ? "Good morning" : hour >= 12 && hour < 18 ? "Good afternoon" : "Good evening";
  const parts: string[] = [];
  if (working > 0) parts.push(`${String(working)} ${plural(working, "agent is", "agents are")} working`);
  if (waiting > 0) parts.push(`${String(waiting)} ${plural(waiting, "needs", "need")} you`);
  return { title, line: parts.length > 0 ? `${parts.join(", ")}.` : "Nothing is running." };
}
