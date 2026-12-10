import { Link, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { useSyncExternalStore } from "react";
import { ApiError } from "../../shared/api/client";
import { EmptyState, ErrorState, LoadingState } from "../../shared/ui/states";
import { useAgent } from "../agents/api";
import { useConversation, useTurns } from "../conversations/api";
import { ConversationView, parseEvents } from "../conversations/conversation-view";
import { mergeBySeq } from "../conversations/model/project";
import { useLiveTurnEvents } from "../conversations/use-conversation-live";
import { useMachinesOf } from "./agent-machines";
import { ChatHeader } from "./chat-header";
import { ScreenPanel, shouldOpenScreen } from "./screen-panel";

/** From this width the screen sits beside the chat; below it, a tab above. */
const SIDE_BY_SIDE = "(min-width: 1280px)";
const subscribeWidth = (cb: () => void): (() => void) => {
  if (typeof window.matchMedia !== "function") return () => undefined;
  const mq = window.matchMedia(SIDE_BY_SIDE);
  mq.addEventListener("change", cb);
  return () => { mq.removeEventListener("change", cb); };
};
const useSideBySide = (): boolean => useSyncExternalStore(subscribeWidth, () => (typeof window.matchMedia === "function" ? window.matchMedia(SIDE_BY_SIDE).matches : true), () => true);

/** One conversation in the main pane: the header bar above a centred column with the log and the composer. */
export function ChatPage() {
  const { conversationId } = useParams({ from: "/c/$conversationId" });
  const navigate = useNavigate();
  const detail = useConversation(conversationId);
  const agent = useAgent(detail.data?.agent.deleted === false ? detail.data.agent.id : null);
  const search = useSearch({ from: "/c/$conversationId" });
  const wide = useSideBySide();
  const { machines } = useMachinesOf(detail.data?.agent.deleted === false ? detail.data.agent.id : null);
  const turns = useTurns(conversationId).turns;
  const live = useLiveTurnEvents(turns.map((t) => t.id));
  const lastTurn = turns[turns.length - 1];
  // only a turn that is still going opens the screen: an old chat whose last reply used the desktop must not start a stream on load
  const openRequested = lastTurn && detail.data?.activeTurn?.id === lastTurn.id ? shouldOpenScreen(mergeBySeq(parseEvents(lastTurn.events), live[lastTurn.id] ?? []), lastTurn.id) : false;

  if (detail.isPending) return <div className="p-6"><LoadingState label="Opening the chat…" skeleton /></div>;
  if (detail.isError) {
    if (detail.error instanceof ApiError && detail.error.status === 404) {
      return (
        <div className="mx-auto w-full max-w-[var(--nx-column-max)] p-6">
          <EmptyState title="This chat no longer exists" description="It may have been deleted." />
          <Link to="/" className="mt-3 inline-block text-[var(--nx-accent)] underline">Home</Link>
        </div>
      );
    }
    return <div className="p-6"><ErrorState error={detail.error} title="Could not open the chat" onRetry={() => void detail.refetch()} /></div>;
  }
  return (
    <div className="flex h-dvh flex-col max-md:h-[calc(100dvh-var(--nx-headerbar-height))]" data-testid="chat-page">
      <ChatHeader summary={detail.data} modelId={agent.data?.modelId ?? undefined} />
      <ScreenPanel key={conversationId} machines={machines} openRequested={openRequested} initialMachineId={search.machine} wide={wide}>
        <div className="mx-auto flex min-h-0 w-full max-w-[var(--nx-column-max)] flex-1 flex-col px-4 py-3">
          <ConversationView
            conversationId={conversationId}
            fill
            hideHeader
            onClose={() => { void navigate({ to: "/" }); }}
            onOpenConversation={(id) => { void navigate({ to: "/c/$conversationId", params: { conversationId: id } }); }}
          />
        </div>
      </ScreenPanel>
    </div>
  );
}
