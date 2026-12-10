import { Button } from "@heroui/react";
import type { AgentSummary } from "@nexus/contracts";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { NEW_CHAT_EVENT } from "../../app/new-chat";
import { errorMessage } from "../../shared/ui/states";
import { useMachinesOf } from "../chat/agent-machines";
import { useCreateConversation } from "../conversations/api";

const CHIP = "nx-field px-2 py-1 text-sm";

/** Starts a chat: say what you want, pick which agent hears it and, if it has one, which machine's screen to watch. */
export function StartComposer({ agents, preferredAgentId, modelConnected, onStarted }: { agents: ReadonlyArray<AgentSummary>; preferredAgentId?: string | undefined; modelConnected: boolean; onStarted: (conversationId: string, machineId: string | undefined) => void }) {
  const offered = agents.filter((a) => a.enabled && a.status === "enabled");
  // what the person picked wins; until then the agent of the latest chat (which may arrive after the agents), then the first one offered
  const [picked, setPicked] = useState("");
  const [machineId, setMachineId] = useState("");
  const [text, setText] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  // an agent chosen earlier may stop being offered (disabled in another tab): the chip, the machines and the send all follow the one it falls back to
  const current = offered.find((a) => a.id === picked)?.id ?? offered.find((a) => a.id === preferredAgentId)?.id ?? offered[0]?.id ?? "";
  const create = useCreateConversation(current);
  const { machines } = useMachinesOf(current || null);
  useEffect(() => { field.current?.focus(); }, []);
  useEffect(() => {
    const fresh = (): void => { setText(""); setMachineId(""); setPicked(""); field.current?.focus(); };
    window.addEventListener(NEW_CHAT_EVENT, fresh);
    return () => { window.removeEventListener(NEW_CHAT_EVENT, fresh); };
  }, []);
  const machine = machines.some((m) => m.id === machineId) ? machineId : "";
  const canSend = modelConnected && current !== "" && text.trim().length > 0 && !create.isPending;

  const submit = (): void => {
    if (!canSend) return;
    void create.mutateAsync(text.trim()).then((r) => { onStarted(r.conversation.id, machine === "" ? undefined : machine); }, () => undefined);
  };

  return (
    <form className="flex flex-col gap-2 border border-[var(--nx-line)] bg-[var(--nx-surface-1)] p-3" style={{ borderRadius: "var(--nx-radius-window)" }} onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <textarea
        ref={field}
        aria-label="Message"
        rows={3}
        disabled={!modelConnected}
        value={text}
        placeholder="What should your agent do?"
        className="w-full resize-none bg-transparent outline-none"
        onChange={(e) => { setText(e.target.value); }}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }}
      />
      <div className="flex flex-wrap items-center gap-2">
        {offered.length > 0 ? (
          <label className="flex items-center gap-1 text-sm text-[var(--nx-ink-2)]">
            <span className="sr-only">Agent</span>
            <select aria-label="Agent" className={CHIP} value={current} onChange={(e) => { setPicked(e.target.value); setMachineId(""); }}>
              {offered.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </label>
        ) : (
          <span className="text-sm text-[var(--nx-ink-2)]">No agent is enabled. <Link to="/agents" className="underline">Enable an agent</Link></span>
        )}
        {machines.length > 0 ? (
          <select aria-label="Machine" className={CHIP} value={machine} onChange={(e) => { setMachineId(e.target.value); }}>
            <option value="">No machine</option>
            {machines.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        ) : (
          <Link to="/agents" className="text-sm text-[var(--nx-ink-2)] underline">Give an agent a machine</Link>
        )}
        {!modelConnected ? (
          <span className="text-sm text-[var(--nx-ink-2)]">No model is connected yet. <Link to="/providers" className="underline">Connect a model</Link></span>
        ) : null}
        <Button type="submit" variant="primary" className="ml-auto" isDisabled={!canSend}>Send</Button>
      </div>
      {create.isError ? <p role="alert" className="text-sm text-[var(--nx-status-danger-ink)]">{errorMessage(create.error)}</p> : null}
    </form>
  );
}
