import { StatusIcons } from "./icons";
import { statusEntry, type StatusDomain } from "./status-vocabulary";

/**
 * The one status component of the product (FR-006): icon + text label + tone from `--nx-status-*`.
 * Colour is never the only signal; under forced colors the icon and the label remain.
 */
export function StatusMark({ domain, value, reason, size = "md", testId }: { domain: StatusDomain; value: string; reason?: string | null; size?: "sm" | "md"; testId?: string }) {
  const { label, icon, tone } = statusEntry(domain, value);
  const Icon = StatusIcons[icon];
  return (
    <span
      className="nx-status-mark"
      data-tone={tone}
      data-size={size}
      data-testid={testId}
      title={reason ?? undefined}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "var(--nx-space-1_5)",
        padding: size === "sm" ? "0 var(--nx-space-1_5)" : "var(--nx-space-0_5) var(--nx-space-2)",
        borderRadius: "var(--nx-radius-full)",
        border: `1px solid var(--nx-status-${tone})`,
        background: `var(--nx-status-${tone}-soft)`,
        color: `var(--nx-status-${tone}-ink)`,
        fontSize: size === "sm" ? "var(--nx-text-xs)" : "var(--nx-text-sm)",
        fontWeight: 500,
        lineHeight: "var(--nx-leading-normal)",
        whiteSpace: "nowrap",
      }}
    >
      <span style={{ color: `var(--nx-status-${tone})`, display: "inline-flex" }}>
        <Icon size="sm" />
      </span>
      <span>{label}</span>
    </span>
  );
}
