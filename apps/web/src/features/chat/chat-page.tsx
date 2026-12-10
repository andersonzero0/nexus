import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { ApiError } from "../../shared/api/client";
import { EmptyState, ErrorState, LoadingState } from "../../shared/ui/states";
import { useAgent } from "../agents/api";
import { useConversation } from "../conversations/api";
import { ConversationView } from "../conversations/conversation-view";
import { ChatHeader } from "./chat-header";

/** One conversation in the main pane: the header bar above a centred column with the log and the composer. */
export function ChatPage() {
  const { conversationId } = useParams({ from: "/c/$conversationId" });
  const navigate = useNavigate();
  const detail = useConversation(conversationId);
  const agent = useAgent(detail.data?.agent.deleted === false ? detail.data.agent.id : null);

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
      <div className="mx-auto flex min-h-0 w-full max-w-[var(--nx-column-max)] flex-1 flex-col px-4 py-3">
        <ConversationView
          conversationId={conversationId}
          fill
          hideHeader
          onClose={() => { void navigate({ to: "/" }); }}
          onOpenConversation={(id) => { void navigate({ to: "/c/$conversationId", params: { conversationId: id } }); }}
        />
      </div>
    </div>
  );
}
