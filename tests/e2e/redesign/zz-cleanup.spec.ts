import { test } from "@playwright/test";
import { resetPlatform, signIn } from "./helpers.ts";

// Runs last (file name sorts last): leaves the platform empty so no desktop container keeps running into the next suite on a shared host.
test("leave the platform empty", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page);
  await resetPlatform(page.request);
});
