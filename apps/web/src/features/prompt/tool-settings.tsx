import { Button } from "@heroui/react";
import type { AgentPromptSettings } from "@nexus/contracts";
import { useEffect, useId, useMemo, useState } from "react";
import { useTools } from "../agents/api";
import { ErrorState } from "../../shared/ui/states";
import { useSavePromptSettings } from "./api";

const COUNT = { min: 1, max: 64 } as const;
const TOKENS = { min: 200, max: 20000 } as const;

/** Tool selection of an agent (spec 004, US7): on/off, the two limits and the pinned tools grouped by their selection group. */
export function ToolSettings({ agentId, tools }: { agentId: string; tools: AgentPromptSettings["tools"] }) {
  const id = useId();
  const save = useSavePromptSettings(agentId);
  const catalog = useTools();
  const [count, setCount] = useState(String(tools.limitCount));
  const [tokens, setTokens] = useState(String(tools.limitTokens));
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => { setCount(String(tools.limitCount)); setTokens(String(tools.limitTokens)); }, [tools.limitCount, tools.limitTokens]);

  const groups = useMemo(() => {
    const out = new Map<string, { key: string; name: string }[]>();
    for (const t of catalog.data ?? []) {
      if (!t.enabled) continue;
      const g = t.group ?? "utility";
      out.set(g, [...(out.get(g) ?? []), { key: t.key, name: t.name }]);
    }
    return [...out.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [catalog.data]);

  const inRange = (v: string, r: { min: number; max: number }) => /^\d+$/.test(v) && Number(v) >= r.min && Number(v) <= r.max;
  const togglePin = (key: string, on: boolean) => {
    const next = on ? [...tools.pinned, key] : tools.pinned.filter((k) => k !== key);
    save.mutate({ tools: { pinned: next } });
  };

  return (
    <section aria-label="Tool selection" className="flex flex-col gap-3" data-testid="tool-settings">
      <label className="flex items-start gap-3">
        <input type="checkbox" role="switch" className="mt-1" checked={tools.selectionEnabled} disabled={save.isPending} onChange={(e) => { save.mutate({ tools: { selectionEnabled: e.target.checked } }); }} />
        <span>
          <span className="font-medium">Choose the tools sent to the model</span>
          <span className="block text-sm text-[var(--nx-ink-2)]">When the agent has more tools than the limits below, each run sends your pinned tools, then whole groups of related tools, and the agent can look for others with a find-tools tool.</span>
        </span>
      </label>
      <form
        aria-label="Tool limits"
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!inRange(count, COUNT)) { setProblem(`The tool count limit must be a whole number between ${String(COUNT.min)} and ${String(COUNT.max)}.`); return; }
          if (!inRange(tokens, TOKENS)) { setProblem(`The tool token limit must be a whole number between ${String(TOKENS.min)} and ${String(TOKENS.max)}.`); return; }
          setProblem(null);
          save.mutate({ tools: { limitCount: Number(count), limitTokens: Number(tokens) } });
        }}
      >
        <label htmlFor={`${id}-count`} className="flex flex-col gap-1 text-sm">Tool count limit ({String(COUNT.min)}–{String(COUNT.max)})
          <input id={`${id}-count`} type="number" className="nx-field p-2" min={COUNT.min} max={COUNT.max} value={count} onChange={(e) => { setCount(e.target.value); }} />
        </label>
        <label htmlFor={`${id}-tokens`} className="flex flex-col gap-1 text-sm">Tool token limit ({String(TOKENS.min)}–{String(TOKENS.max)})
          <input id={`${id}-tokens`} type="number" className="nx-field p-2" min={TOKENS.min} max={TOKENS.max} value={tokens} onChange={(e) => { setTokens(e.target.value); }} />
        </label>
        <Button type="submit" variant="secondary" isDisabled={save.isPending}>Save limits</Button>
      </form>
      {problem ? <p role="alert" className="text-sm text-[var(--nx-status-danger)]">{problem}</p> : null}
      <div className="flex flex-col gap-2">
        <h4 className="font-medium">Pinned tools</h4>
        <p className="text-sm text-[var(--nx-ink-2)]">Pinned tools are always sent (up to 20).</p>
        {groups.map(([group, items]) => (
          <fieldset key={group} aria-label={group} className="flex flex-col gap-1">
            <legend className="text-sm font-medium">{group}</legend>
            {items.map((t) => (
              <label key={t.key} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={tools.pinned.includes(t.key)} disabled={save.isPending} onChange={(e) => { togglePin(t.key, e.target.checked); }} />
                {t.name} <code className="text-xs text-[var(--nx-ink-2)]">{t.key}</code>
              </label>
            ))}
          </fieldset>
        ))}
      </div>
      {save.isError ? <ErrorState error={save.error} title="Could not save the tool settings" /> : null}
    </section>
  );
}
