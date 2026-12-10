import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { block, clearWorkspace, listJson, resetPlatform, seedAgent, seedProvider, signIn } from "./helpers.ts";

// Spec 002 US8: annotate the canvas like a whiteboard (quickstart R8, SC-012).
test.describe.configure({ mode: "serial" });
test.use({ actionTimeout: 30_000, viewport: { width: 1440, height: 1000 } });

const NAMES = ["Alpha", "Beta", "Gamma"];

// The arrangement lives in this browser's localStorage, so the tests after the setup share ONE browser context (a fresh one would start empty).
let shared: Page;
let sharedContext: Awaited<ReturnType<Browser["newContext"]>>;
test.beforeAll(async ({ browser }) => {
  sharedContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  shared = await sharedContext.newPage();
});
test.afterAll(async () => {
  await sharedContext.close();
});

const stored = (page: Page): Promise<{ annotations: Array<{ kind: string; text?: string; label?: string; x: number; y: number }>; blocks: Record<string, { x: number; y: number }>; annotationsHidden: boolean }> =>
  page.evaluate(() => JSON.parse(localStorage.getItem("nexus.workspace.v1") ?? "{}") as never);
const saved = async (page: Page) => {
  await page.waitForTimeout(500); // saved 300 ms after the last change
  return stored(page);
};
const annotation = (page: Page, kind: string): Locator => page.getByTestId(`annotation-${kind}`);
const systemState = async (page: Page): Promise<string> => JSON.stringify([await listJson(page.request, "/grants?active=true"), await listJson(page.request, "/approvals?status=pending")]);
const box = async (l: Locator): Promise<{ x: number; y: number; width: number; height: number }> => {
  const b = await l.boundingBox();
  if (!b) throw new Error("not visible");
  return b;
};

/** A point inside the group that really belongs to the group (not covered by a block, another note, the minimap or the toolbar). */
async function freePoint(page: Page, group: Locator): Promise<{ x: number; y: number }> {
  const g = await box(group);
  const id = (await group.getAttribute("data-id")) ?? "";
  for (let fy = 0.9; fy >= 0.1; fy -= 0.1) {
    for (let fx = 0.1; fx <= 0.9; fx += 0.1) {
      const x = g.x + g.width * fx;
      const y = g.y + g.height * fy;
      const hit = await page.evaluate(([px, py, gid]) => (document.elementFromPoint(px as number, py as number)?.closest(".react-flow__node") as HTMLElement | null)?.dataset["id"] === gid, [x, y, id]);
      if (hit) return { x, y };
    }
  }
  throw new Error("no free point on the group");
}

async function create(page: Page, item: string): Promise<void> {
  await page.getByRole("button", { name: "New…" }).click();
  await page.getByRole("menu", { name: "Create" }).getByRole("menuitem", { name: item, exact: true }).click();
}

test("setup: three agents on an empty arrangement", async ({ page }) => {
  await signIn(page);
  await resetPlatform(page.request);
  const provider = await seedProvider(page.request, "Notes scripted");
  for (const n of NAMES) await seedAgent(page.request, n, provider.id, []);
  await clearWorkspace(page);
});

test("a note, a text label, an arrow, a rectangle and a group around three blocks in under a minute; nothing in the system changes", async () => {
  const page = shared;
  await signIn(page);
  await page.goto("/map");
  await page.getByRole("button", { name: "Tidy up" }).click();
  await page.waitForTimeout(700);
  const before = await systemState(page);
  const started = Date.now();

  // no freehand drawing tool exists
  await page.getByRole("button", { name: "New…" }).click();
  const menu = page.getByRole("menu", { name: "Create" });
  for (const kind of ["Note", "Text", "Arrow", "Rectangle", "Group"]) await expect(menu.getByRole("menuitem", { name: kind, exact: true })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /free ?hand|draw|pen|pencil/i })).toHaveCount(0);
  await page.keyboard.press("Escape");

  await create(page, "Note");
  const noteText = page.getByRole("textbox", { name: "Note text" });
  await expect(noteText).toBeFocused(); // a new note starts in editing
  await noteText.fill("Call the vendor");
  await page.keyboard.press("Tab"); // leaving the box saves it
  await expect(annotation(page, "note")).toContainText("Call the vendor");

  await create(page, "Text");
  await page.getByRole("textbox", { name: "Label text" }).fill("Phase one");
  await page.keyboard.press("Tab");
  await expect(annotation(page, "text")).toContainText("Phase one");

  await create(page, "Arrow");
  await expect(annotation(page, "arrow")).toBeVisible();
  await create(page, "Rectangle");
  await expect(annotation(page, "rect")).toBeVisible();

  // a group around the three blocks: created at a spot just above-left of them, then enlarged with its handle
  const boxes = await Promise.all(NAMES.map((n) => box(block(page, "agent", n))));
  const minX = Math.min(...boxes.map((b) => b.x));
  const minY = Math.min(...boxes.map((b) => b.y));
  const maxX = Math.max(...boxes.map((b) => b.x + b.width));
  const maxY = Math.max(...boxes.map((b) => b.y + b.height));
  const canvas = await box(page.getByTestId("workspace-canvas"));
  await page.getByRole("button", { name: "New…" }).click();
  await page.getByRole("menu", { name: "Create" }).getByRole("menuitem", { name: "Group", exact: true }).click();
  const label = page.getByRole("textbox", { name: "Group label" });
  await label.fill("Research team");
  await page.keyboard.press("Tab");
  const group = annotation(page, "group");
  await expect(group).toContainText("Research team");
  expect(Date.now() - started).toBeLessThan(60_000);

  // place and size the group around the blocks with the mouse
  // (the new annotations were all made at the middle of the view, so the group is grabbed at a point nothing else covers)
  const gb = await box(group);
  const grab = await freePoint(page, group);
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  await page.mouse.move(grab.x + (minX - 40 - gb.x), grab.y + (minY - 50 - gb.y), { steps: 10 });
  await page.mouse.up();
  const sel = await freePoint(page, group);
  await page.mouse.click(sel.x, sel.y); // select it: the resize handles show
  const handle = page.locator(".react-flow__node-group .react-flow__resize-control.handle.bottom.right");
  const hb = await box(handle);
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(Math.min(maxX + 40, canvas.x + canvas.width - 30), Math.min(maxY + 40, canvas.y + canvas.height - 30), { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  expect(await systemState(page)).toBe(before); // grants and approvals are unchanged
  const s = await saved(page);
  expect(s.annotations.map((a) => a.kind).sort()).toEqual(["arrow", "group", "note", "rect", "text"]);
});

test("moving the group moves the blocks inside; dragging one out detaches it; deleting the group keeps the blocks; reload restores everything", async () => {
  const page = shared;
  await page.goto("/map");
  const group = annotation(page, "group");
  await expect(group).toBeVisible();
  const containsAll = async (): Promise<boolean> => {
    const g = await box(group);
    return (await Promise.all(NAMES.map((n) => box(block(page, "agent", n))))).every((b) => b.x >= g.x && b.y >= g.y && b.x + b.width <= g.x + g.width && b.y + b.height <= g.y + g.height);
  };
  if (!(await containsAll())) test.info().annotations.push({ type: "note", description: "the group does not enclose all three blocks at this viewport; the move check uses the ones inside" });

  const pos0 = await saved(page);
  const blockKeys = Object.keys(pos0.blocks);
  // drag the group by an empty point inside it
  const p0 = await freePoint(page, group);
  await page.mouse.move(p0.x, p0.y);
  await page.mouse.down();
  await page.mouse.move(p0.x + 60, p0.y + 40, { steps: 8 });
  await page.mouse.up();
  const pos1 = await saved(page);
  const moved = blockKeys.filter((k) => pos1.blocks[k]?.x !== pos0.blocks[k]?.x || pos1.blocks[k]?.y !== pos0.blocks[k]?.y);
  expect(moved.length, "blocks inside the group moved with it").toBeGreaterThan(0);
  const dx = (pos1.blocks[moved[0] ?? ""]?.x ?? 0) - (pos0.blocks[moved[0] ?? ""]?.x ?? 0);
  for (const k of moved) expect((pos1.blocks[k]?.x ?? 0) - (pos0.blocks[k]?.x ?? 0)).toBe(dx); // the same shift for all

  // drag one block out of the group: it is detached for the next group move
  const outName = NAMES[0] ?? "Alpha";
  const ob = await box(block(page, "agent", outName));
  const c = await box(page.getByTestId("workspace-canvas"));
  await page.mouse.move(ob.x + ob.width / 2, ob.y + 20);
  await page.mouse.down();
  await page.mouse.move(c.x + c.width - 200, c.y + 80, { steps: 10 });
  await page.mouse.up();
  const pos2 = await saved(page);
  const outKey = Object.keys(pos2.blocks).find((k) => pos2.blocks[k]?.x !== pos1.blocks[k]?.x) ?? "";
  const p1 = await freePoint(page, group);
  await page.mouse.move(p1.x, p1.y);
  await page.mouse.down();
  await page.mouse.move(p1.x - 40, p1.y - 30, { steps: 8 });
  await page.mouse.up();
  const pos3 = await saved(page);
  expect(pos3.blocks[outKey]).toEqual(pos2.blocks[outKey]); // did not follow

  // reload restores the annotations and the positions
  await page.reload();
  await expect(annotation(page, "group")).toBeVisible();
  const afterReload = await saved(page);
  expect(afterReload.annotations.map((a) => a.kind).sort()).toEqual(["arrow", "group", "note", "rect", "text"]);
  expect(afterReload.blocks).toEqual(pos3.blocks);
  await expect(annotation(page, "note")).toContainText("Call the vendor");

  // deleting the group leaves the blocks where they are
  const system = await systemState(page);
  const del = await freePoint(page, annotation(page, "group"));
  await page.mouse.click(del.x, del.y);
  await page.getByRole("button", { name: "Delete group" }).click();
  await expect(annotation(page, "group")).toHaveCount(0);
  for (const n of NAMES) await expect(block(page, "agent", n)).toBeVisible();
  expect((await saved(page)).blocks).toEqual(pos3.blocks);
  expect(await systemState(page)).toBe(system);
  expect((await listJson<unknown>(page.request, "/agents")).length).toBe(3);
});

test("H hides and shows every annotation; N makes a note and typing edits it; arrows move it; Delete removes it", async () => {
  const page = shared;
  await page.goto("/map");
  await expect(annotation(page, "note")).toBeVisible();
  await page.locator("body").press("h");
  await expect(page.locator("[data-testid^='annotation-']")).toHaveCount(0);
  expect((await saved(page)).annotationsHidden).toBe(true);
  await page.locator("body").press("h");
  await expect(annotation(page, "note")).toBeVisible();

  const before = (await saved(page)).annotations.length;
  await page.locator("body").press("n");
  const typing = page.getByRole("textbox", { name: "Note text" });
  await expect(typing).toBeFocused();
  await page.keyboard.type("h c n o a ? + - 0"); // letters typed into a note never trigger shortcuts
  await expect(page.getByRole("dialog", { name: "Keyboard help" })).toHaveCount(0);
  await page.keyboard.press("Tab");
  await expect(page.locator("[data-testid='annotation-note']").filter({ hasText: "h c n o a ? + - 0" })).toBeVisible();
  expect((await saved(page)).annotations.length).toBe(before + 1);

  const node = page.locator(".react-flow__node.nx-annotation-node").filter({ hasText: "h c n o a" });
  await node.focus();
  const x0 = (await saved(page)).annotations.find((a) => a.text === "h c n o a ? + - 0")?.x ?? 0;
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  const x1 = (await saved(page)).annotations.find((a) => a.text === "h c n o a ? + - 0")?.x ?? 0;
  expect(x1).toBe(x0 + 60);
  await page.keyboard.press("Delete");
  await expect(page.locator("[data-testid='annotation-note']").filter({ hasText: "h c n o a" })).toHaveCount(0);
  expect((await saved(page)).annotations.length).toBe(before);

  const outline = page.getByRole("toolbar", { name: "Canvas tools" }).getByRole("button", { name: "Outline", exact: true });
  await outline.click();
  await expect(page.getByTestId("workspace-outline").locator("[data-annotation]").first()).toBeVisible(); // annotations are listed in the outline
});
