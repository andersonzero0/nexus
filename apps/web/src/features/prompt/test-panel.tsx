import { Button } from "@heroui/react";
import type { PromptTestConfig, PromptTestCreate, PromptTestView } from "@nexus/contracts";
import { useId, useState } from "react";
import { ErrorState, LoadingState } from "../../shared/ui/states";
import { useCreatePromptTests, usePromptTest } from "./api";

const VERDICT_LABEL = { will_run: "would run", would_ask_approval: "would ask for approval", would_be_denied: "would be denied" } as const;
const MODE_LABEL = { default: "Default", custom: "Custom", off: "Off" } as const;
const STATE_LABEL = { queued: "Waiting…", running: "Running…", done: "Done", failed: "Failed", expired: "Expired" } as const;

/** One finished or running Test: the model's answer and every call it proposed, with what the platform would do. Nothing was run. */
export function TestResultView({ test }: { test: PromptTestView }) {
  return (
    <article className="nx-card flex flex-col gap-2 p-3" aria-label={`Test ${test.label}`} data-testid={`prompt-test-${test.label}`} data-state={test.state}>
      <h4 className="font-medium">Test {test.label} · {MODE_LABEL[test.config.baseMode]}</h4>
      <p role="status" aria-live="polite" className="text-sm" data-testid="test-state">{STATE_LABEL[test.state]}</p>
      {test.state === "failed" && test.error ? <p role="alert" className="text-sm text-[var(--nx-status-danger)]">{test.error.code}: {test.error.message}</p> : null}
      {test.result ? (
        <>
          <p className="whitespace-pre-wrap text-sm" data-testid="test-text">{test.result.text || "(no text)"}</p>
          {test.result.toolCalls.length === 0 ? <p className="text-sm text-[var(--nx-ink-2)]">It proposed no tool calls.</p> : (
            <ul className="flex flex-col gap-1 text-sm" aria-label="Proposed tool calls" data-testid="test-calls">
              {test.result.toolCalls.map((c, i) => (
                <li key={i} data-verdict={c.verdict}>
                  <code>{c.name}</code>{" "}
                  <span className="rounded-full border border-[var(--nx-line)] px-2 py-0.5 text-xs" data-testid="verdict-chip">{VERDICT_LABEL[c.verdict]}</span>
                  {c.reason ? <span className="text-[var(--nx-ink-2)]"> — {c.reason}</span> : null}
                </li>
              ))}
            </ul>
          )}
          <p className="text-xs text-[var(--nx-ink-2)]">{String(test.promptTokens)} tokens in · {String(test.result.outputTokens)} out · {String(test.result.durationMs)} ms. Nothing was run and nothing was saved.</p>
        </>
      ) : null}
    </article>
  );
}

function Running({ id }: { id: string }) {
  const q = usePromptTest(id);
  if (q.isPending) return <LoadingState label="Starting the test…" />;
  if (q.isError) return <ErrorState error={q.error} title="Could not read the test" />;
  if (q.data === null) return <p className="text-sm text-[var(--nx-ink-2)]" data-testid="test-expired">This test expired. Run it again.</p>;
  return <TestResultView test={q.data} />;
}

/** "Test": send a sample message through one or two prompt configurations and compare what the model proposes. No run is created. */
export function PromptTestPanel({ agentId, hasCustom }: { agentId: string; hasCustom: boolean }) {
  const id = useId();
  const [message, setMessage] = useState("");
  const [sideBySide, setSideBySide] = useState(false);
  const [a, setA] = useState<PromptTestConfig["baseMode"]>("default");
  const [b, setB] = useState<PromptTestConfig["baseMode"]>("off");
  const create = useCreatePromptTests(agentId);
  const submit = (): void => {
    const body: PromptTestCreate = {
      sampleMessage: message.trim(),
      configs: [{ label: "A", baseMode: a }, ...(sideBySide ? [{ label: "B" as const, baseMode: b }] : [])],
    };
    create.mutate(body);
  };
  const modes = (["default", "custom", "off"] as const).filter((m) => m !== "custom" || hasCustom);
  return (
    <section aria-label="Test" className="nx-card flex flex-col gap-3 p-3" data-testid="prompt-test-panel">
      <h3 className="font-semibold">Test</h3>
      <p className="text-sm text-[var(--nx-ink-2)]">Try a message and see what the agent would do. Nothing runs: it only shows the calls the agent proposes and what would happen to each.</p>
      <label htmlFor={`${id}-msg`} className="font-medium">Sample message</label>
      <textarea id={`${id}-msg`} className="nx-field min-h-20 p-2 text-sm" maxLength={4000} value={message} onChange={(e) => { setMessage(e.target.value); }} />
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-sm">Configuration A
          <select className="nx-field px-2 py-1" value={a} onChange={(e) => { setA(e.target.value as typeof a); }}>{modes.map((m) => (<option key={m} value={m}>{MODE_LABEL[m]}</option>))}</select>
        </label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={sideBySide} onChange={(e) => { setSideBySide(e.target.checked); }} />Compare side by side</label>
        {sideBySide ? (
          <label className="flex items-center gap-2 text-sm">Configuration B
            <select className="nx-field px-2 py-1" value={b} onChange={(e) => { setB(e.target.value as typeof b); }}>{modes.map((m) => (<option key={m} value={m}>{MODE_LABEL[m]}</option>))}</select>
          </label>
        ) : null}
      </div>
      <div>
        <Button size="sm" variant="primary" isDisabled={message.trim() === "" || create.isPending} onPress={submit}>{create.isPending ? "Starting…" : "Run test"}</Button>
      </div>
      {create.isError ? <ErrorState error={create.error} title="Could not start the test" /> : null}
      {create.data ? (
        <div className={create.data.tests.length > 1 ? "grid gap-3 sm:grid-cols-2" : "flex flex-col gap-3"} data-testid="test-results">
          {create.data.tests.map((t) => (<Running key={t.id} id={t.id} />))}
        </div>
      ) : null}
    </section>
  );
}
