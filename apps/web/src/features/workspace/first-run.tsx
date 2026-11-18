import { Button } from "@heroui/react";
import { AgentIcon, MachineIcon } from "../../shared/ui/icons";
import { FirstRunGuideArt } from "../../shared/personality/slots";

/** Empty workspace guide (FR-014). The slot below the actions is reserved for the personality character (US7). */
export function FirstRun({ onCreateAgent, onCreateMachine }: { onCreateAgent: () => void; onCreateMachine: () => void }) {
  return (
    <section data-testid="first-run" aria-labelledby="first-run-title" className="nx-card pointer-events-auto mx-auto flex max-w-md flex-col gap-3 p-6 text-center">
      <div data-slot="character" aria-hidden="true" className="flex justify-center">
        <FirstRunGuideArt />
      </div>
      <h2 id="first-run-title" className="text-[length:var(--nx-text-xl)]">
        Get started
      </h2>
      <p className="text-[var(--nx-ink-2)]">Your workspace is empty. Create an agent and a machine, then draw a line between them to give the agent access.</p>
      <div className="flex flex-wrap justify-center gap-2">
        <Button onPress={onCreateAgent}>
          <AgentIcon size="sm" />
          Create your first agent
        </Button>
        <Button variant="secondary" onPress={onCreateMachine}>
          <MachineIcon size="sm" />
          Create a machine
        </Button>
      </div>
    </section>
  );
}
