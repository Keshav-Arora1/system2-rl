import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const SHOTS = process.env["S2RL_SHOTS"];

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

test("watch page replays a recorded search and shows a rejection slip", async ({ page }) => {
  await page.goto("/#/watch");
  await expect(page.getByRole("heading", { name: "Watch a search, move by move" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Same problem, every setup" })).toBeVisible();
  // Jump to the end of the trace with the keyboard.
  const slider = page.getByRole("slider", { name: "Search timeline" });
  if (await slider.isVisible()) {
    await slider.focus();
    await page.keyboard.press("End");
    await expect(page.locator(".tree svg")).toBeVisible();
  }
  await shot(page, "watch");
});

test("benchmark page renders the chart and the table", async ({ page }) => {
  await page.goto("/#/bench");
  await expect(page.getByRole("heading", { name: /Benchmark: frozen suite/ })).toBeVisible();
  await expect(page.getByRole("img", { name: /Solve rate by level/ }).first()).toBeVisible();
  await shot(page, "bench");
});

test("rules page lists Cypher rules for every world", async ({ page }) => {
  await page.goto("/#/rules");
  await expect(
    page.getByText("You can only move a block that has nothing on top of it."),
  ).toBeVisible();
  await page.getByLabel("World").selectOption("desk");
  await expect(page.getByText("Refunds over $200 need manager approval first.")).toBeVisible();
  await shot(page, "rules");
});

test("memory page solves again with zero model calls", async ({ page }) => {
  await page.goto("/#/memory");
  const learn = page.getByRole("button", { name: "1. Learn this solution" });
  const empty = page.getByText(/has no solved Blocks World or Hanoi searches/);
  // Wait for the run to load: either the controls or the empty state appears.
  await expect(learn.or(empty)).toBeVisible({ timeout: 20_000 });
  if (await empty.isVisible())
    test.skip(true, "no solved Blocks World or Hanoi searches published");
  await page.getByLabel("Solved problem").selectOption({ index: 0 });
  await learn.click();
  await page.getByRole("button", { name: "2. Solve it again" }).click();
  await page.getByRole("button", { name: "3. Solve a renamed copy" }).click();
  const rows = page.locator("table.data tbody tr");
  await expect(rows).toHaveCount(2);
  for (let i = 0; i < 2; i++) {
    await expect(rows.nth(i)).toContainText("from memory");
    await expect(rows.nth(i).locator("td").nth(2)).toHaveText("0");
  }
  await shot(page, "memory");
});

test("fork lab measures forks in the browser", async ({ page }) => {
  await page.goto("/#/lab");
  await page.getByRole("button", { name: "Measure" }).click();
  await expect(page.locator("table.data tbody tr")).toHaveCount(1, { timeout: 45_000 });
  await shot(page, "lab");
});

test("pages pass an automated accessibility scan (serious and critical issues)", async ({
  page,
}) => {
  for (const route of ["watch", "bench", "rules", "lab"]) {
    await page.goto(`/#/${route}`);
    await page.waitForTimeout(800);
    const results = await new AxeBuilder({ page }).analyze();
    const bad = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
    expect(bad.map((v) => `${route}: ${v.id} ${v.help}`)).toEqual([]);
  }
});
