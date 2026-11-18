/** One call to the host bridge, made only after the gateway authorized the operation. */
export type HostBridgeRequest =
  | { readonly kind: "fs"; readonly resourceId: string; readonly action: "list" | "read" | "write" | "delete"; readonly body: unknown; readonly timeoutMs: number; readonly signal: AbortSignal }
  | { readonly kind: "terminal"; readonly resourceId: string; readonly body: unknown; readonly timeoutMs: number; readonly signal: AbortSignal };

/** The host bridge as the adapters see it: the HTTP status and parsed body, or a throw when it is unreachable. */
export interface HostBridgePort {
  call(req: HostBridgeRequest): Promise<{ readonly status: number; readonly body: unknown }>;
  /** Whether the bridge is reachable and holds `resourceId`. */
  holds(resourceId: string): Promise<boolean>;
}
