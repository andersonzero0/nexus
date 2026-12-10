import { Link } from "@tanstack/react-router";
import { BackIcon } from "./icons";

/**
 * One click back to the canvas from a page outside it. The canvas restores its remembered viewport and, from
 * `sessionStorage["nexus.workspace.selection"]` read through `SelectionSchema`, the selection (invalid ⇒ none).
 */
export function BackToWorkspace() {
  return (
    <Link to="/map" className="nx-back-link" data-testid="back-to-workspace">
      <BackIcon size="sm" />
      Back to workspace
    </Link>
  );
}
