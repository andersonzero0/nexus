import type { ReactNode } from "react";

/** One short explanation per overview section: what it will show and how to get something there (FR-062). */
export const EMPTY_COPY = {
  agents: { title: "No agents yet", text: "An agent is a worker with instructions and a model. Create one to get started." },
  active: { title: "Nothing is running", text: "Tasks you start appear here while they work, with a link to watch them live." },
  recent: { title: "No finished tasks yet", text: "Finished, failed and cancelled tasks are listed here after their first run." },
  environments: { title: "No machines yet", text: "A machine is a desktop an agent can see and use. Create one from the canvas." },
  resources: { title: "No resources yet", text: "Resources are the things agents can use: a desktop, a browser, a terminal. They appear when a machine is created." },
  approvals: { title: "Nothing is waiting for you", text: "When an agent asks to do something you marked 'ask me first', it shows up here." },
  events: { title: "Nothing notable has happened", text: "Failures, approval requests and lost resources are listed here as they happen." },
} as const;

export function SectionEmpty({ section }: { section: keyof typeof EMPTY_COPY }): ReactNode {
  const c = EMPTY_COPY[section];
  return (
    <p className="text-sm text-[var(--nx-ink-2)]" data-testid={`empty-${section}`}>
      <strong className="text-[var(--nx-ink-1)]">{c.title}.</strong> {c.text}
    </p>
  );
}
