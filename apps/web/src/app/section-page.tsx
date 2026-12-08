import type { ComponentType, ReactElement } from "react";
import { SectionTabs } from "../shared/ui/section-tabs";
import { PLACES, type PlaceId } from "./sections";

/** Wraps a page so the tabs of its place sit above it (Machines, Activity, Settings group several old pages). */
export function withSection(placeId: PlaceId, Page: ComponentType): () => ReactElement {
  const place = PLACES.find((p) => p.id === placeId);
  const tabs = place?.tabs ?? [];
  function Sectioned() {
    return (
      <>
        {place && tabs.length > 0 ? <SectionTabs label={`${place.label} sections`} tabs={tabs} /> : null}
        <Page />
      </>
    );
  }
  Sectioned.displayName = `Section(${placeId})`;
  return Sectioned;
}
