import { z } from "zod";

export const RESOURCE_TYPES = [
  "desktop",
  "browser",
  "terminal",
  "filesystem",
  "host_filesystem",
  "host_terminal",
  "mcp_server",
] as const;
export const ResourceTypeSchema = z.enum(RESOURCE_TYPES);
export type ResourceType = z.infer<typeof ResourceTypeSchema>;

export const CAPABILITY_ACCESS = ["read", "write"] as const;
export const SENSITIVITIES = ["low", "medium", "high"] as const;
export const MILESTONES = ["M1", "M2", "M3"] as const;

export interface CapabilityDefinition {
  readonly key: string;
  readonly resourceType: ResourceType;
  readonly access: (typeof CAPABILITY_ACCESS)[number];
  readonly sensitivity: (typeof SENSITIVITIES)[number];
  readonly defaultRequiresApproval: boolean;
  readonly milestone: (typeof MILESTONES)[number];
}

/** Exactly the 15 rows of contracts/resource-adapters.md "Capability catalog". */
export const CAPABILITY_CATALOG = [
  { key: "desktop.view", resourceType: "desktop", access: "read", sensitivity: "low", defaultRequiresApproval: false, milestone: "M1" },
  { key: "desktop.input", resourceType: "desktop", access: "write", sensitivity: "medium", defaultRequiresApproval: false, milestone: "M1" },
  { key: "browser.navigate", resourceType: "browser", access: "read", sensitivity: "low", defaultRequiresApproval: false, milestone: "M1" },
  { key: "browser.read", resourceType: "browser", access: "read", sensitivity: "low", defaultRequiresApproval: false, milestone: "M1" },
  { key: "browser.interact", resourceType: "browser", access: "write", sensitivity: "medium", defaultRequiresApproval: false, milestone: "M1" },
  { key: "browser.download", resourceType: "browser", access: "write", sensitivity: "high", defaultRequiresApproval: true, milestone: "M1" },
  { key: "terminal.exec", resourceType: "terminal", access: "write", sensitivity: "medium", defaultRequiresApproval: false, milestone: "M2" },
  { key: "fs.read", resourceType: "filesystem", access: "read", sensitivity: "low", defaultRequiresApproval: false, milestone: "M2" },
  { key: "fs.write", resourceType: "filesystem", access: "write", sensitivity: "medium", defaultRequiresApproval: false, milestone: "M2" },
  { key: "fs.delete", resourceType: "filesystem", access: "write", sensitivity: "high", defaultRequiresApproval: true, milestone: "M2" },
  { key: "host_fs.read", resourceType: "host_filesystem", access: "read", sensitivity: "medium", defaultRequiresApproval: false, milestone: "M3" },
  { key: "host_fs.write", resourceType: "host_filesystem", access: "write", sensitivity: "high", defaultRequiresApproval: true, milestone: "M3" },
  { key: "host_fs.delete", resourceType: "host_filesystem", access: "write", sensitivity: "high", defaultRequiresApproval: true, milestone: "M3" },
  { key: "host_terminal.exec", resourceType: "host_terminal", access: "write", sensitivity: "high", defaultRequiresApproval: true, milestone: "M3" },
  { key: "mcp.invoke", resourceType: "mcp_server", access: "write", sensitivity: "medium", defaultRequiresApproval: false, milestone: "M3" },
] as const satisfies readonly CapabilityDefinition[];

export type CapabilityKey = (typeof CAPABILITY_CATALOG)[number]["key"];
export const CAPABILITY_KEYS = CAPABILITY_CATALOG.map((c) => c.key) as unknown as readonly [CapabilityKey, ...CapabilityKey[]];
export const CapabilityKeySchema = z.enum(CAPABILITY_KEYS);

export const getCapability = (key: string): CapabilityDefinition | undefined =>
  (CAPABILITY_CATALOG as readonly CapabilityDefinition[]).find((c) => c.key === key);

export const capabilitiesForType = (type: ResourceType): readonly CapabilityDefinition[] =>
  (CAPABILITY_CATALOG as readonly CapabilityDefinition[]).filter((c) => c.resourceType === type);
