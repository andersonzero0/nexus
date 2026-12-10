import type { Page } from "@playwright/test";

/** Page names that now live under a place of the sidebar (tabs inside the place); everything else is a place link itself. */
const PLACE_OF: Readonly<Record<string, string>> = {
  Environments: "Machines",
  Resources: "Machines",
  "Host access": "Machines",
  Integrations: "Machines",
  Executions: "Activity",
  Audit: "Activity",
  Providers: "Settings",
};

/** Opens a page by the name it had in the old flat navigation: place link first, then its tab. "Approvals" is the Inbox place. */
export async function goTo(page: Page, name: string): Promise<void> {
  const main = page.getByRole("navigation", { name: "Main" });
  if (name === "Approvals") {
    await main.getByRole("link", { name: "Inbox" }).click();
    return;
  }
  const place = PLACE_OF[name];
  if (!place) {
    await main.getByRole("link", { name, exact: true }).click();
    return;
  }
  await main.getByRole("link", { name: place, exact: true }).click();
  await page.getByRole("navigation", { name: `${place} sections` }).getByRole("link", { name, exact: true }).click();
}
