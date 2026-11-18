/**
 * Piixpal loader — SP-1 outcome: path (3), a lazy `import("piixpal/min")` in its OWN chunk (≈ 97 KB gz, under the 150 KB budget), fetched
 * only when personality is effective and a slot mounts, from the app's own origin (never the CDN tag). Importing it registers the custom
 * elements (`piix-sprite`, …); a failure resolves `false` and every slot then renders nothing.
 */
let pending: Promise<boolean> | undefined;

export function loadPiixpal(): Promise<boolean> {
  pending ??= import("piixpal/min").then(
    () => true,
    () => false,
  );
  return pending;
}

/** Test seam: forget the cached load. */
export const resetPiixpalLoader = (): void => {
  pending = undefined;
};
