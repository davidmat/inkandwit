/**
 * A page with work under way stays still until somebody asks it to keep itself up to date (#763):
 * the keyboard's place and a half-filled form outlive the time at which it used to load again.
 */
import { expect, it } from "vitest";
import { library, newContext, open, PORTAL, usePortal } from "./portal";

usePortal();

/** Models used to load itself again every ten seconds. */
const PAST_A_REFRESH = 11_000;

it("keeps Models still while every library is embedded, and a watched page fresh", async () => {
  await newContext({ viewport: { width: 1280, height: 900 } });
  library.settings.reembed = {
    model: "@cf/embed",
    done: 3,
    total: 9,
    running: true,
    startedAt: Date.now(),
    finishedAt: null,
  };
  const models = await open();
  await models.goto(`${PORTAL}/models`);
  const query = models.locator('input[name="query"]');
  await query.fill("half a thought");
  const watched = await models.context().newPage();
  await watched.goto(`${PORTAL}/models/progress`);
  await watched.getByRole("link", { name: "Keep this page up to date" }).click();
  await watched.getByText("3 of 9 done").waitFor();

  library.settings.reembed.done = 7;
  await watched.getByText("7 of 9 done").waitFor({ timeout: PAST_A_REFRESH });
  await models.waitForTimeout(2_000);
  expect(await query.inputValue()).toBe("half a thought");
  expect(await models.evaluate("document.activeElement.name")).toBe("query");
  expect(await models.getByText("3 of 9 done").count()).toBe(1);

  // Once it is done there is nothing to wait for, and the page stops by itself.
  library.settings.reembed = { ...library.settings.reembed, running: false, finishedAt: 1 };
  await watched.getByText("Every library was re-embedded").waitFor({ timeout: PAST_A_REFRESH });
  expect(await watched.locator('meta[http-equiv="refresh"]').count()).toBe(0);
}, 60_000);
