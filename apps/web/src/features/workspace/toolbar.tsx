import { Button } from "@heroui/react";
import { FitIcon, PlusIcon, SearchIcon, TidyIcon } from "../../shared/ui/icons";

/** Canvas tools (spec FR-010/012): create, search, fit, tidy. Zoom lives in React Flow's own labelled controls. */
export function CanvasToolbar({ onCreate, onSearch, onFit, onTidy, disabled = false }: { onCreate: () => void; onSearch: () => void; onFit: () => void; onTidy: () => void; disabled?: boolean }) {
  return (
    <div role="toolbar" aria-label="Canvas tools" data-testid="canvas-toolbar" className="nx-card flex items-center gap-1 p-1" style={{ zIndex: "var(--nx-z-panel)" }}>
      <Button size="sm" variant="primary" onPress={onCreate} isDisabled={disabled}>
        <PlusIcon size="sm" />
        New…
      </Button>
      <Button size="sm" variant="ghost" onPress={onSearch}>
        <SearchIcon size="sm" />
        Search
        <kbd className="ml-1 text-xs text-[var(--nx-ink-2)]">Ctrl K</kbd>
      </Button>
      <Button size="sm" variant="ghost" onPress={onFit}>
        <FitIcon size="sm" />
        Fit everything
      </Button>
      <Button size="sm" variant="ghost" onPress={onTidy}>
        <TidyIcon size="sm" />
        Tidy up
      </Button>
    </div>
  );
}
