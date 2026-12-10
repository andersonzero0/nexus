/** Home listens for this: New chat while already on Home must still clear the draft and focus the composer. */
export const NEW_CHAT_EVENT = "nexus:new-chat";
export const requestNewChat = (): void => { window.dispatchEvent(new Event(NEW_CHAT_EVENT)); };
