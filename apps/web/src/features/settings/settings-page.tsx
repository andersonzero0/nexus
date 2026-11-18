import { Button } from "@heroui/react";
import { setThemePreference, type ThemePreference } from "../../shared/theme";
import { useThemePreference } from "../../shared/theme/use-theme";
import { MoonIcon, SunIcon, ThemeIcon, type NexusIcon } from "../../shared/ui/icons";
import { PageLayout } from "../../shared/ui/states";

const OPTIONS: ReadonlyArray<{ value: ThemePreference; label: string; Icon: NexusIcon; hint: string }> = [
  { value: "system", label: "System", Icon: ThemeIcon, hint: "Follow this device" },
  { value: "light", label: "Light", Icon: SunIcon, hint: "Warm paper" },
  { value: "dark", label: "Dark", Icon: MoonIcon, hint: "Graphite" },
];

/** Theme preference: one choice shared with the shell's theme button (`nexus.theme`, applied before first paint). */
export function ThemeControl() {
  const pref = useThemePreference();
  return (
    <div role="group" aria-label="Theme" className="flex flex-wrap gap-2">
      {OPTIONS.map(({ value, label, Icon }) => (
        <Button
          key={value}
          size="sm"
          variant={pref === value ? "primary" : "secondary"}
          aria-pressed={pref === value}
          onPress={() => {
            setThemePreference(value);
          }}
        >
          <Icon size="sm" />
          {label}
        </Button>
      ))}
    </div>
  );
}

export function SettingsPage() {
  return (
    <PageLayout title="Settings" description="Appearance and local preferences.">
      <section aria-labelledby="appearance-heading" className="nx-card flex max-w-xl flex-col gap-3 p-4">
        <h2 id="appearance-heading" className="text-[length:var(--nx-text-lg)]">
          Appearance
        </h2>
        <p className="text-sm text-[var(--nx-ink-2)]">NEXUS follows your device by default. Your choice is remembered in this browser.</p>
        <ThemeControl />
      </section>
    </PageLayout>
  );
}
