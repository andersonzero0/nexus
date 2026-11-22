/** `executions.task` of a handoff turn (spec 003, R17). */
export const HANDOFF_TASK_TEXT = "Write a handoff note for a new conversation";

/**
 * The fixed instruction of a handoff turn. The note is written by the agent, reviewed and edited by the owner, and only then starts a
 * new conversation: it is the only thing that carries over. It never asks the agent to act (a handoff turn has no tools).
 */
export const HANDOFF_PROMPT = [
  "Write a handoff note so that a new conversation can continue this work without the earlier messages.",
  "Cover, in plain text:",
  "1. What was done so far, and why.",
  "2. The decisions that were taken and the options that were rejected, with the reason.",
  "3. Problems that are still open.",
  "4. The next steps.",
  "5. The state of any machine, folder or resource in use (what is open, what was changed).",
  "Write at most 1,500 words, as plain text without markup. Do not call tools: they are not available while writing this note.",
].join("\n");
