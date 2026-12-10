import { useParams } from "@tanstack/react-router";

/** The conversation in the main pane (content arrives in Task 4 of the phase 2 plan). */
export function ChatPage() {
  const { conversationId } = useParams({ from: "/c/$conversationId" });
  return <div className="p-6" data-testid="chat-stub">{conversationId}</div>;
}
