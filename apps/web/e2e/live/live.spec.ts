/**
 * The Live page end to end, with real model calls: Relate (WebAssembly) and
 * the search run in the browser, and the model is reached through the proxy
 * of `pnpm s2rl serve` with the keys in .env. Skipped unless S2RL_LIVE=1,
 * because it spends free-tier quota and depends on the provider being up.
 *
 *   pnpm test:live
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test.skip(!process.env["S2RL_LIVE"], "calls a real model; run with S2RL_LIVE=1 (pnpm test:live)");

test("a live Blocks World search calls the small model and reports its outcome", async ({
  page,
}) => {
  test.setTimeout(300_000);
  await page.goto("/#/live");
  await page.getByLabel("World").selectOption("blocks");
  // 6 blocks: big enough that some states have more than 4 legal moves, so the model is asked
  // (smaller tasks and the 1- and 2-ticket desk are solved by Relate's checks alone).
  await page.getByLabel("Level").selectOption({ label: "6 blocks" });
  // Without the tab's skill graph, the outcome has to come from the model and the search.
  await page.getByLabel("Use this tab's skill graph").uncheck();
  await page.getByRole("button", { name: "Run search" }).click();

  const outcome = page.getByText(/^(Solved in \d+ moves|Stopped: .+) with \d+ model calls/);
  await expect(outcome).toBeVisible({ timeout: 280_000 });
  const text = (await outcome.textContent()) ?? "";
  console.log(`live outcome: ${text}`);
  const calls = Number(/with (\d+) model calls/.exec(text)?.[1] ?? 0);
  expect(calls, "the search should have asked the model at least once").toBeGreaterThan(0);
  await expect(page.getByRole("slider", { name: "Search timeline" })).toBeVisible();

  const scan = await new AxeBuilder({ page }).analyze();
  const bad = scan.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(bad.map((v) => `live: ${v.id} ${v.help}`)).toEqual([]);
});
