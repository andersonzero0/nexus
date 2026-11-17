import type { VisualCapture } from "@nexus/contracts";
import { captureImageUrl } from "./api";

const time = (c: VisualCapture): string => new Date(c.capturedAt).toLocaleTimeString();

/** Newest-last list of captures; picking one selects it (and its timeline entry). Thumbnails are the stored images, scaled by CSS. */
export function CaptureStrip({ captures, selectedId, onSelect }: { captures: readonly VisualCapture[]; selectedId: string | null; onSelect: (c: VisualCapture) => void }) {
  if (captures.length === 0) return null;
  return (
    <ul aria-label="Captures" className="flex gap-2 overflow-x-auto pb-1" data-testid="capture-strip">
      {captures.map((c) => (
        <li key={c.id} className="shrink-0">
          <button
            type="button"
            aria-pressed={selectedId === c.id}
            aria-label={`Capture at ${time(c)}`}
            data-capture-id={c.id}
            onClick={() => { onSelect(c); }}
            className={`block w-28 overflow-hidden rounded-[var(--nx-radius-md)] border-2 ${selectedId === c.id ? "border-primary" : "border-separator"}`}
          >
            <img src={captureImageUrl(c.id)} alt="" loading="lazy" className="aspect-video w-full object-cover" />
            <span className="block px-1 text-left text-xs text-muted">{time(c)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** One stored capture at full width. */
export function CaptureView({ capture, onBack }: { capture: VisualCapture; onBack: (() => void) | null }) {
  return (
    <figure className="flex flex-col gap-2" data-testid="capture-view" data-capture-id={capture.id}>
      <img src={captureImageUrl(capture.id)} alt={`Desktop capture taken at ${time(capture)}`} className="w-full rounded-[var(--nx-radius-md)] border border-separator" />
      <figcaption className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted">
        <span>
          Capture · {time(capture)} · {capture.width}×{capture.height}
        </span>
        {onBack ? (
          <button type="button" onClick={onBack} className="rounded-[var(--nx-radius-md)] border border-separator px-2 py-1 text-foreground">
            Back to live view
          </button>
        ) : null}
      </figcaption>
    </figure>
  );
}
