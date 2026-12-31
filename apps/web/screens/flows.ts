/**
 * The concept's five walkthroughs as flows (milestone 15, `docs/design-review.md`): each step is a
 * screen of the harness, with what the owner does on it, drawn at desktop size in the light theme.
 * `pnpm --filter @library/web flows [out dir]` saves `flow--<flow>-<step>-<what>--desktop-light.png`.
 * The fixtures do not change when the owner acts, so a step after a move opens the screen the move
 * leads to.
 */
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Page } from "playwright";
import { startHarness } from "./harness.ts";

interface Step {
  what: string;
  path: string;
  act?: (page: Page) => Promise<void>;
}

const addLink = (url: string) => async (page: Page) => {
  await page.getByRole("button", { name: /^Add/ }).first().click();
  const dialog = page.getByRole("dialog", { name: "Add to your Library" });
  await dialog.getByRole("textbox").first().fill(url);
};

const select = (text: string) => async (page: Page) => {
  await page.evaluate((words) => {
    const walker = document.createTreeWalker(document.querySelector("main") ?? document.body, 4);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent?.indexOf(words) ?? -1;
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + words.length);
      const selection = getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      node.parentElement?.scrollIntoView({ block: "center" });
      const box = range.getBoundingClientRect();
      node.parentElement?.dispatchEvent(
        new MouseEvent("mouseup", { bubbles: true, clientX: box.right, clientY: box.bottom }),
      );
      return;
    }
  }, text);
};

const FLOWS: Step[][] = [
  // 1. An article you read, highlight and finish.
  [
    { what: "Save a link from Add", path: "/", act: addLink("https://example.org/bitter-lesson") },
    { what: "It is at the top of Reading", path: "/" },
    { what: "Read it, progress moves", path: "/items/a1" },
    {
      what: "Select a passage to highlight",
      path: "/items/a1",
      act: select("general methods that leverage computation"),
    },
    {
      what: "Press Mark as read in the toolbar",
      path: "/items/a1",
      act: async (page) => {
        await page
          .getByRole("navigation", { name: "Item" })
          .getByRole("button", { name: "Mark as read" })
          .click();
      },
    },
    { what: "It is a source in the Encyclopedia", path: "/encyclopedia/pg1" },
  ],
  // 2. An article that, on second thought, isn't interesting.
  [
    {
      what: "Open the row's More menu",
      path: "/",
      act: async (page) => {
        await page
          .getByRole("button", { name: /^More for / })
          .first()
          .click();
      },
    },
    {
      what: "Archive, with Undo in the notice",
      path: "/",
      act: async (page) => {
        await page
          .getByRole("button", { name: /^More for / })
          .first()
          .click();
        await page
          .getByRole("menuitem", { name: "Archive" })
          .or(page.getByRole("button", { name: "Archive" }))
          .first()
          .click();
      },
    },
    { what: "In the Archive, Delete is in its menu", path: "/?shelf=stacks" },
  ],
  // 3. A GitHub repo.
  [
    { what: "Save the repo", path: "/", act: addLink("https://github.com/cloudflare/agents") },
    { what: "It goes to Reference", path: "/reference" },
    { what: "The README in the reader, no Mark as read", path: "/items/r1" },
  ],
  // 4. A repo that turns out to be deprecated.
  [
    { what: "Reference", path: "/reference" },
    {
      what: "Open it, More holds Delete",
      path: "/items/r3",
      act: async (page) => {
        await page.getByRole("button", { name: "More for this item" }).click();
      },
    },
    {
      what: "Delete, with Undo",
      path: "/items/r3",
      act: async (page) => {
        await page.getByRole("button", { name: "More for this item" }).click();
        await page
          .getByRole("menuitem", { name: "Delete" })
          .or(page.getByRole("button", { name: "Delete" }))
          .first()
          .click();
      },
    },
    { what: "The Bulletin lists the revised pages", path: "/bulletin" },
    { what: "Deleted holds it, with Restore", path: "/deleted" },
  ],
  // 5. The same repo, found through the Encyclopedia.
  [
    { what: "A page that cites the repo", path: "/encyclopedia/pg1" },
    {
      what: "Comment: this repo is deprecated",
      path: "/encyclopedia/pg1",
      act: async (page) => {
        const form = page.getByRole("form", { name: "New comment" });
        await form.getByRole("textbox").fill("This repo is deprecated, drop it.");
        await form.scrollIntoViewIfNeeded();
      },
    },
    {
      what: "The Librarian answers in the rail",
      path: "/encyclopedia/pg1",
      act: async (page) => {
        await page.getByRole("region", { name: "Comments" }).scrollIntoViewIfNeeded();
      },
    },
    { what: "Its moves are in Activity, with Undo", path: "/activity" },
  ],
];

async function main() {
  const out = resolve(process.argv[2] ?? "flows-out");
  mkdirSync(out, { recursive: true });
  const harness = await startHarness(5196);
  try {
    for (const [f, flow] of FLOWS.entries()) {
      for (const [s, step] of flow.entries()) {
        const page = await harness.open(
          { name: "flow", path: step.path, states: ["ready"] },
          "desktop",
          "light",
          "ready",
        );
        try {
          await step.act?.(page);
          await page.waitForTimeout(400);
        } catch (e) {
          console.error(`flow ${f + 1} step ${s + 1}: ${(e as Error).message.split("\n")[0]}`);
        }
        const slug = step.what
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/-$/, "");
        const file = `flow--${f + 1}-${s + 1}-${slug}--desktop-light.png`;
        await page.screenshot({ path: join(out, file) });
        await page.close();
        console.log(file);
      }
    }
  } finally {
    await harness.close();
  }
}

await main();
