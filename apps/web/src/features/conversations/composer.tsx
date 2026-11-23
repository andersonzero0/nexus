import { Button } from "@heroui/react";
import { MAX_MESSAGE_CHARS } from "@nexus/contracts";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ApiError } from "../../shared/api/client";
import { errorMessage } from "../../shared/ui/states";

export interface ComposerProps {
  /** From the server (`ConversationDetail.canSend`): the UI never decides this itself. */
  readonly canSend: boolean;
  /** Why sending is blocked right now, shown instead of letting the owner type into a dead end. */
  readonly blockedMessage: string | null;
  /** A reply is being written: messages sent now wait and are delivered at the agent's next step (FR-012). */
  readonly replying: boolean;
  /** Sends the (trimmed) text; rejects with the server's refusal, in which case the text is kept. */
  readonly onSend: (text: string) => Promise<unknown>;
  readonly onStop?: (() => void) | undefined;
  readonly stopping?: boolean;
  /** Text given back to the input (Stop, a rejected message): added before whatever is typed, joined by a blank line. */
  readonly restore?: { readonly id: number; readonly text: string } | null;
  /** What the owner can do about a refusal (e.g. "Continue in a new conversation"). */
  readonly refusalAction?: ((error: ApiError) => ReactNode) | undefined;
  /** Two rows, and the help text on the same line as the buttons: for a chat that shares its panel with a screen. */
  readonly compact?: boolean;
  readonly placeholder?: string;
}

/** Enter sends, Shift+Enter adds a line. Empty text is never sent; a refusal keeps the text and says why (FR-004, FR-010). */
export function Composer({ canSend, blockedMessage, replying, onSend, onStop, stopping = false, restore, refusalAction, placeholder = "Write a message…", compact = false }: ComposerProps) {
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const id = useId();
  const ref = useRef<HTMLTextAreaElement>(null);
  const lastRestore = useRef<number | null>(null);
  const trimmed = text.trim();
  const tooLong = text.length > MAX_MESSAGE_CHARS;
  const disabled = !canSend || pending;

  useEffect(() => {
    if (!restore || restore.id === lastRestore.current) return;
    lastRestore.current = restore.id;
    setText((current) => (current.trim().length > 0 ? `${restore.text}\n\n${current}` : restore.text));
    ref.current?.focus();
  }, [restore]);

  const submit = async (): Promise<void> => {
    if (disabled || trimmed.length === 0 || tooLong) return;
    setPending(true);
    setError(null);
    try {
      await onSend(trimmed);
      setText("");
    } catch (e) {
      setError(e); // the text stays: nothing was stored
    } finally {
      setPending(false);
    }
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    void submit();
  };

  const help = (
    <p id={`${id}-help`} className="text-xs text-[var(--nx-ink-2)]">
        {blockedMessage ? <span role="status" data-testid="composer-blocked">{blockedMessage}</span> : replying ? "The agent is working. What you send now is delivered at its next step." : "Enter sends, Shift+Enter adds a line."}
        {" "}
        <span className={tooLong ? "text-[var(--nx-status-danger-ink)]" : ""}>{text.length.toLocaleString()} / {MAX_MESSAGE_CHARS.toLocaleString()}</span>
      </p>
  );
  const buttons = (
    <div className="flex shrink-0 justify-end gap-2">
        {replying && onStop ? <Button size="sm" variant="danger-soft" isDisabled={stopping} onPress={onStop}>Stop</Button> : null}
        <Button type="submit" size="sm" isDisabled={disabled || trimmed.length === 0 || tooLong}>{replying ? "Send (waits for the agent)" : "Send"}</Button>
      </div>
  );

  return (
    <form
      className="flex flex-col gap-2"
      aria-label="Write to the agent"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <label htmlFor={id} className="sr-only">Message</label>
      <textarea
        id={id}
        ref={ref}
        value={text}
        rows={compact ? 2 : 3}
        disabled={!canSend}
        placeholder={placeholder}
        aria-describedby={`${id}-help`}
        aria-invalid={tooLong}
        className="nx-field p-2"
        data-testid="composer-input"
        onChange={(e) => { setText(e.target.value); }}
        onKeyDown={onKeyDown}
      />
      {compact ? <div className="flex items-center justify-between gap-2">{help}{buttons}</div> : help}
      {tooLong ? <p role="alert" className="text-sm text-[var(--nx-status-danger-ink)]">A message can have at most {MAX_MESSAGE_CHARS.toLocaleString()} characters; this one has {text.length.toLocaleString()}.</p> : null}
      {error !== null ? (
        <div role="alert" className="text-sm text-[var(--nx-status-danger-ink)]" data-testid="composer-error">
          <p>{errorMessage(error)}</p>
          {error instanceof ApiError && error.code === "PENDING_QUEUE_FULL" ? <p>The agent has to catch up first: wait for it to take what is already waiting, or stop it.</p> : null}
          {error instanceof ApiError && refusalAction ? refusalAction(error) : null}
        </div>
      ) : null}
      {compact ? null : buttons}
    </form>
  );
}
