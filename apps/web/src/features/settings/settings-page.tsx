import { Button } from "@heroui/react";
import { setThemePreference, type ThemePreference } from "../../shared/theme";
import { useThemePreference } from "../../shared/theme/use-theme";
import { MoonIcon, SunIcon, ThemeIcon, type NexusIcon } from "../../shared/ui/icons";
import { BackToWorkspace } from "../../shared/ui/back-to-workspace";
import { usePersonality } from "../../shared/personality/provider";
import { PageLayout } from "../../shared/ui/states";
import { Preferences } from "./preferences";
import { ProfileSection } from "./profile-section";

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

/** "Characters and stickers": on by default, effective at once on every screen (FR-032). */
export function PersonalityControl() {
  const { enabled, setEnabled } = usePersonality();
  return (
    <label className="flex items-start gap-3">
      <input type="checkbox" role="switch" checked={enabled} onChange={(e) => { setEnabled(e.target.checked); }} className="mt-1" />
      <span>
        <span className="font-medium">Characters and stickers</span>
        <span className="block text-sm text-[var(--nx-ink-2)]">Small pixel friends on empty pages and celebrations. They never cover your work.</span>
      </span>
    </label>
  );
}

export function SettingsPage() {
  return (
    <PageLayout title="Settings" description="Appearance, live view, waiting limits and data retention." actions={<BackToWorkspace />}>
      <section aria-labelledby="appearance-heading" className="nx-card flex max-w-xl flex-col gap-3 p-4">
        <h2 id="appearance-heading" className="text-[length:var(--nx-text-lg)]">
          Appearance
        </h2>
        <p className="text-sm text-[var(--nx-ink-2)]">NEXUS follows your device by default. Your choice is remembered in this browser.</p>
        <ThemeControl />
        <PersonalityControl />
      </section>
      <section aria-labelledby="profile-heading" className="nx-card mt-4 flex max-w-xl flex-col gap-3 p-4">
        <h2 id="profile-heading" className="text-[length:var(--nx-text-lg)]">
          About you
        </h2>
        <ProfileSection />
      </section>
      <section aria-labelledby="platform-heading" className="nx-card mt-4 flex max-w-xl flex-col gap-3 p-4">
        <h2 id="platform-heading" className="text-[length:var(--nx-text-lg)]">
          Platform
        </h2>
        <Preferences />
      </section>
    </PageLayout>
  );
}
