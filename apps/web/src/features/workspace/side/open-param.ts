import { z } from "zod";

/** The `open` search param of `/` (data-model §2.5c): which side panel is open. Anything else is "no panel". */
const OpenSchema = z.string().regex(/^(?:(?:env|agent|res):[0-9a-f-]{36}|models|overview)$/);

export type OpenTarget =
  | { readonly kind: "environment"; readonly id: string }
  | { readonly kind: "agent"; readonly id: string }
  | { readonly kind: "resource"; readonly id: string }
  | { readonly kind: "models" }
  | { readonly kind: "overview" };

/** Validates a raw search value; invalid or unknown ⇒ `undefined` (never thrown). */
export function parseOpen(value: unknown): string | undefined {
  const parsed = OpenSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export function toTarget(open: string | undefined): OpenTarget | null {
  if (!open || !parseOpen(open)) return null;
  if (open === "models") return { kind: "models" };
  if (open === "overview") return { kind: "overview" };
  const [prefix, id = ""] = open.split(":");
  if (prefix === "env") return { kind: "environment", id };
  if (prefix === "agent") return { kind: "agent", id };
  return { kind: "resource", id };
}

export function fromTarget(target: OpenTarget): string {
  if (target.kind === "models" || target.kind === "overview") return target.kind;
  return `${target.kind === "environment" ? "env" : target.kind === "agent" ? "agent" : "res"}:${target.id}`;
}

/** The block (`env:<id>` …) that a panel belongs to, where focus returns when it closes. */
export const blockKeyOf = (target: OpenTarget): string | null => (target.kind === "models" || target.kind === "overview" ? null : fromTarget(target));

/**
 * The `conversation` search param (spec 003): which conversation the agent card shows, `?open=agent:<id>&conversation=<id>`.
 * Valid only next to an `agent:` panel; anything else is "no conversation" (never thrown).
 */
export function parseConversationParam(value: unknown, open: string | undefined): string | undefined {
  if (!open?.startsWith("agent:")) return undefined;
  const parsed = z.uuid().safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
