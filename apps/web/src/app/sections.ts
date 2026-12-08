export type PlaceId = "home" | "inbox" | "agents" | "machines" | "activity" | "settings";

export interface PlaceTab {
  readonly to: string;
  readonly label: string;
}

export interface Place {
  readonly id: PlaceId;
  readonly label: string;
  readonly to: string;
  /** Pages grouped under this place; tab labels keep today's link names (e2e contract). */
  readonly tabs?: ReadonlyArray<PlaceTab>;
}

export const PLACES: ReadonlyArray<Place> = [
  { id: "home", label: "Home", to: "/" },
  { id: "inbox", label: "Inbox", to: "/approvals" },
  { id: "agents", label: "Agents", to: "/agents" },
  {
    id: "machines",
    label: "Machines",
    to: "/environments",
    tabs: [
      { to: "/environments", label: "Environments" },
      { to: "/resources", label: "Resources" },
      { to: "/host", label: "Host access" },
      { to: "/integrations", label: "Integrations" },
    ],
  },
  {
    id: "activity",
    label: "Activity",
    to: "/executions",
    tabs: [
      { to: "/executions", label: "Executions" },
      { to: "/audit", label: "Audit" },
    ],
  },
  {
    id: "settings",
    label: "Settings",
    to: "/settings",
    tabs: [
      { to: "/settings", label: "Settings" },
      { to: "/providers", label: "Providers" },
    ],
  },
];

const matches = (pathname: string, to: string) => pathname === to || (to !== "/" && pathname.startsWith(`${to}/`));

/** The sidebar place a pathname belongs to; unknown paths fall back to Home. */
export function placeOf(pathname: string): PlaceId {
  for (const place of PLACES) {
    if (matches(pathname, place.to) || place.tabs?.some((tab) => matches(pathname, tab.to))) return place.id;
  }
  return "home";
}
