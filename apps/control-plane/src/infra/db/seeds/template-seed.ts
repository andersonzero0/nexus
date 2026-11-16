import { LINUX_DESKTOP_MANIFEST } from "@nexus/contracts";
import { uuidv7 } from "@nexus/domain";
import { sql } from "drizzle-orm";
import type { Database } from "../client.js";
import { environmentTemplates } from "../schema/index.js";

/**
 * Seeds the first environment template (`linux-desktop` 1.0.0). Idempotent: an existing row keeps its `image_status`
 * and `image_digest` (set when the image is built); only the manifest/name/ref follow the shipped manifest.
 */
export async function seedEnvironmentTemplates(db: Database): Promise<void> {
  await db
    .insert(environmentTemplates)
    .values({
      id: uuidv7(),
      key: LINUX_DESKTOP_MANIFEST.key,
      name: "Linux Desktop",
      description: "XFCE desktop with Chromium, streamed live; exposes desktop and browser resources.",
      imageRef: LINUX_DESKTOP_MANIFEST.image.ref,
      manifest: LINUX_DESKTOP_MANIFEST,
    })
    .onConflictDoUpdate({
      target: environmentTemplates.key,
      set: { name: sql`excluded.name`, description: sql`excluded.description`, imageRef: sql`excluded.image_ref`, manifest: sql`excluded.manifest`, updatedAt: sql`now()` },
    });
}
