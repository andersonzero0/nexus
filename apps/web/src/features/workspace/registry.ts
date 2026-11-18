import type { ComponentType } from "react";
import { AgentIcon, ArrowIcon, GroupIcon, MachineIcon, NoteIcon, PlugIcon, RectIcon, TextIcon, type NexusIcon } from "../../shared/ui/icons";
import type { AnnotationKind } from "./model/annotations";
import { describeBlock } from "./model/describe";
import type { Block, BlockKind } from "./model/types";

/**
 * Block registry (FR-053, data-model §2.7). Every kind of thing the canvas can show is one definition here, so later features
 * (001 US9 integrations, US8 host) add a block kind without reworking the canvas. `integration` and `host` are reserved.
 */
export type RegisteredKind = BlockKind | "integration" | "host" | AnnotationKind;

export interface BlockKindDefinition {
  readonly kind: RegisteredKind;
  /** What the person reads ("Machine" for `environment`; data identifiers keep `environment`). */
  readonly label: string;
  readonly icon: NexusIcon;
  /** Whether the platform supports it now; reserved kinds are `false` until their endpoints exist. */
  available(): boolean;
  /** Shown disabled in the create menu when not available. */
  readonly unavailableHint?: string;
  /** Kinds an agent line may be drawn to / from this kind (drag-to-connect and drag-to-empty). */
  canConnectFrom(kind: RegisteredKind): boolean;
  /** Connectable sub-targets of a block (machine: its resources). */
  ports(block: Block): readonly { resourceId: string }[];
  describe(block: Block): string;
  /** Quick-create form and side panel components are attached by the features that own them. */
  QuickCreateForm?: ComponentType<{ at: { x: number; y: number }; onDone: (createdId: string | null) => void }>;
  panel?: ComponentType<{ id: string; onClose: () => void }>;
}

const REGISTRY = new Map<RegisteredKind, BlockKindDefinition>();

export function register(def: BlockKindDefinition): void {
  REGISTRY.set(def.kind, def);
}
export const getKind = (kind: RegisteredKind): BlockKindDefinition | undefined => REGISTRY.get(kind);
export const allKinds = (): readonly BlockKindDefinition[] => [...REGISTRY.values()];
/** Kinds listed in the create menu, in order. */
export const CREATE_ORDER: readonly RegisteredKind[] = ["agent", "environment", "resource", "integration", "host", "note", "text", "arrow", "rect", "group"];

const noPorts = (): readonly { resourceId: string }[] => [];

register({
  kind: "agent",
  label: "Agent",
  icon: AgentIcon,
  available: () => true,
  canConnectFrom: () => false,
  ports: noPorts,
  describe: describeBlock,
});
register({
  kind: "environment",
  label: "Machine",
  icon: MachineIcon,
  available: () => true,
  canConnectFrom: (from) => from === "agent",
  ports: (b) => (b.kind === "environment" ? b.ports : []),
  describe: describeBlock,
});
register({
  kind: "resource",
  label: "Manual resource",
  icon: PlugIcon,
  available: () => true,
  canConnectFrom: (from) => from === "agent",
  ports: noPorts,
  describe: describeBlock,
});
register({
  kind: "integration",
  label: "Integration",
  icon: PlugIcon,
  available: () => false,
  unavailableHint: "coming with integrations",
  canConnectFrom: (from) => from === "agent",
  ports: noPorts,
  describe: describeBlock,
});
register({
  kind: "host",
  label: "This computer",
  icon: MachineIcon,
  available: () => false,
  unavailableHint: "coming with host access",
  canConnectFrom: (from) => from === "agent",
  ports: noPorts,
  describe: describeBlock,
});

/** Annotations are the person's own drawings (FR-036..041): local, never connectable, never part of the system. */
const annotation = (kind: AnnotationKind, label: string, icon: NexusIcon): void => {
  register({ kind, label, icon, available: () => true, canConnectFrom: () => false, ports: noPorts, describe: () => label });
};
annotation("note", "Note", NoteIcon);
annotation("text", "Text", TextIcon);
annotation("arrow", "Arrow", ArrowIcon);
annotation("rect", "Rectangle", RectIcon);
annotation("group", "Group", GroupIcon);
