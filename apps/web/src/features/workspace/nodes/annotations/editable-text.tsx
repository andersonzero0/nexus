import { useEffect, useRef, useState } from "react";
import { useAnnotationActions } from "./context";

/**
 * The person's own text, rendered ONLY as React text (never HTML). Double-click or Enter edits it; a new note starts in editing.
 * It wraps and scrolls inside its own box, so long text never spills over a block.
 */
export function EditableText({ id, value, onCommit, maxLength, label, className = "", placeholder = "Write something…" }: { id: string; value: string; onCommit: (text: string) => void; maxLength: number; label: string; className?: string; placeholder?: string }) {
  const { editingId, setEditing } = useAnnotationActions();
  const editing = editingId === id;
  const [draft, setDraft] = useState(value);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!editing) return;
    setDraft(value);
    // a node that was just created is hidden until React Flow has measured it: keep trying to focus for a moment
    let tries = 0;
    const timer = setInterval(() => {
      const el = ref.current;
      if (el && document.activeElement !== el) {
        el.focus();
        if (document.activeElement === el) el.select();
      }
      if ((el && document.activeElement === el) || ++tries > 20) clearInterval(timer);
    }, 50);
    return () => {
      clearInterval(timer);
    };
    // when editing starts only
  }, [editing]);
  if (editing) {
    return (
      <textarea
        ref={ref}
        className={`nx-ann-edit nodrag nopan nowheel ${className}`}
        aria-label={label}
        maxLength={maxLength}
        value={draft}
        onChange={(e) => { setDraft(e.target.value); }}
        onBlur={() => {
          onCommit(draft);
          setEditing(null);
        }}
        onKeyDown={(e) => {
          e.stopPropagation(); // typing must never trigger a canvas shortcut
          if (e.key === "Escape") {
            setDraft(value);
            setEditing(null);
          }
        }}
      />
    );
  }
  return (
    <p className={`nx-ann-text nowheel ${className}`} onDoubleClick={() => { setEditing(id); }}>
      {value || <span className="nx-ann-placeholder">{placeholder}</span>}
    </p>
  );
}
