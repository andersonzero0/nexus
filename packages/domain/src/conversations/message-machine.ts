import { DomainError } from "../errors.js";

/** data-model "State machine" of owner messages. `new` is a message that has not been stored yet. */
export const MESSAGE_STATES = ["new", "pending", "delivered", "discarded"] as const;
export type MessageState = (typeof MESSAGE_STATES)[number];

export const MESSAGE_TRANSITIONS: Readonly<Record<MessageState, readonly MessageState[]>> = {
  new: ["delivered", "pending"], // delivered = starts a turn (no active turn); pending = a turn is active
  pending: ["delivered", "discarded"],
  delivered: [],
  discarded: [],
};

export const canTransitionMessage = (from: MessageState, to: MessageState): boolean => MESSAGE_TRANSITIONS[from].includes(to);

export const isFinalMessage = (s: MessageState): boolean => MESSAGE_TRANSITIONS[s].length === 0;

export function transitionMessage(from: MessageState, to: MessageState): MessageState {
  if (!canTransitionMessage(from, to)) {
    throw new DomainError("INVALID_TRANSITION", `A message cannot move from ${from} to ${to}`, { from, to });
  }
  return to;
}
