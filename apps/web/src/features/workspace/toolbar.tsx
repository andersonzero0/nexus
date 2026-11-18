import { Button } from "@heroui/react";
import { Link } from "@tanstack/react-router";
import { AuditIcon, DashboardIcon, ExecutionsIcon, FitIcon, KeyboardIcon, ListIcon, NoteIcon, PlugIcon, PlusIcon, SearchIcon, SettingsIcon, TidyIcon } from "../../shared/ui/icons";

/** Route of the audit trail (delivered by feature 001 US6). */
export const AUDIT_TRAIL_ROUTE = "/audit";

/** Canvas tools (spec FR-010/012): create, search, fit, tidy, models, and one-action links to settings and execution history. */
export function CanvasToolbar({ onCreate, onSearch, onFit, onTidy, onModels, onOverview, onOutline, outlineOpen, onHelp, annotationsHidden, onToggleAnnotations, disabled = false }: { annotationsHidden: boolean; onToggleAnnotations: () => void; onCreate: () => void; onSearch: () => void; onFit: () => void; onTidy: () => void; onModels: () => void; onOverview: () => void; onOutline: () => void; outlineOpen: boolean; onHelp: () => void; disabled?: boolean }) {
  return (
    <div role="toolbar" aria-label="Canvas tools" data-testid="canvas-toolbar" className="nx-card flex flex-wrap items-center gap-1 p-1" style={{ zIndex: "var(--nx-z-panel)" }}>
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
      <Button size="sm" variant="ghost" onPress={onOverview}>
        <DashboardIcon size="sm" />
        Overview
      </Button>
      <Button size="sm" variant="ghost" onPress={onModels}>
        <PlugIcon size="sm" />
        Models
      </Button>
      <Button size="sm" variant="ghost" aria-pressed={outlineOpen} onPress={onOutline}>
        <ListIcon size="sm" />
        Outline
      </Button>
      <Button size="sm" variant="ghost" onPress={onHelp}>
        <KeyboardIcon size="sm" />
        Keyboard help
      </Button>
      <Button size="sm" variant="ghost" aria-pressed={annotationsHidden} onPress={onToggleAnnotations}>
        <NoteIcon size="sm" />
        {annotationsHidden ? "Show notes" : "Hide notes"}
      </Button>
      <Link to="/executions" className="nx-toolbar-link">
        <ExecutionsIcon size="sm" />
        Executions
      </Link>
      <Link to="/settings" className="nx-toolbar-link">
        <SettingsIcon size="sm" />
        Settings
      </Link>
      <Link to={AUDIT_TRAIL_ROUTE} className="nx-toolbar-link">
        <AuditIcon size="sm" />
        Audit trail
      </Link>
    </div>
  );
}
