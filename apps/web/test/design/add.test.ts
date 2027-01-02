// @vitest-environment node
/** What the design reviews measured of the welcome and the Add dialog (see `kit.ts`), kept from slipping back. */
import { describe, expect, it } from "vitest";
import { designHarness, named } from "./kit.ts";

const harness = designHarness(5221);

describe("the welcome and the Add dialog, screen by screen (#469)", () => {
  it("gives each way a card with room for its address and its buttons, and a phone what a phone can do", async () => {
    for (const size of ["desktop", "tablet-landscape", "phone"] as const) {
      const page = await harness.open(named("library-reading"), size, "light", "empty");
      try {
        await page.locator(".way-buttons").getByRole("button", { name: "Copy" }).waitFor();
        const drawn = await page.evaluate(() => {
          const box = (el: Element) => {
            const rect = el.getBoundingClientRect();
            return {
              left: Math.round(rect.left),
              top: Math.round(rect.top),
              width: Math.round(rect.width),
              height: Math.round(rect.height),
              bottom: Math.round(rect.bottom),
            };
          };
          const ways = document.querySelector(".ways") as HTMLElement;
          const address = ways.querySelector(".copy-row code") as HTMLElement;
          return {
            cards: [...ways.children].map(box),
            headings: [...ways.querySelectorAll("h3")].map((h) => h.textContent),
            words: ways.textContent ?? "",
            address: {
              ...box(address),
              line: Number.parseFloat(getComputedStyle(address).lineHeight),
            },
            buttons: [...ways.querySelectorAll(".way-buttons > *")].map(box),
            line: box(document.querySelector(".first-ways > p") as Element),
          };
        });
        expect(drawn.cards.length, size).toBe(3);
        if (size === "desktop") {
          // Three in a row, each wide enough for what it holds.
          expect(new Set(drawn.cards.map((card) => card.top)).size).toBe(1);
          for (const card of drawn.cards) expect(card.width).toBeGreaterThanOrEqual(320);
          expect(drawn.headings).toEqual([
            "Add a link or a file",
            "Save from Chrome",
            "Connect an assistant",
          ]);
        } else {
          // One under another, no wider than the line above them.
          for (const card of drawn.cards) {
            expect(card.left, size).toBe(drawn.cards[0]?.left);
            expect(card.width, size).toBeLessThanOrEqual(560);
          }
          for (let i = 1; i < drawn.cards.length; i++)
            expect(drawn.cards[i]?.top, size).toBeGreaterThan(drawn.cards[i - 1]?.bottom ?? 0);
          // Nothing is dropped on a touch screen, and no Chrome extension installed on one.
          expect(drawn.headings, size).toEqual([
            "Add a link or a file",
            "Share from another app",
            "Connect an assistant",
          ]);
          expect(drawn.words, size).not.toMatch(/drop|Chrome|extension/i);
        }
        // The connector's address is one line, and what is done with it one row under it: two
        // buttons of one height, neither in two lines.
        expect(drawn.address.height, size).toBeLessThan(drawn.address.line * 2 + 12);
        expect(drawn.buttons.length, size).toBe(2);
        const [copy, guide] = drawn.buttons;
        expect(copy?.top, size).toBe(guide?.top);
        expect(copy?.height, size).toBe(guide?.height);
        expect(copy?.height, size).toBeLessThanOrEqual(44);
        expect(copy?.top, size).toBeGreaterThanOrEqual(drawn.address.top + drawn.address.height);
        expect(guide?.left, size).toBeGreaterThan((copy?.left ?? 0) + (copy?.width ?? 0));
      } finally {
        await page.close();
      }
    }
    // An empty shelf of a library that holds something says less on a phone, and offers the same.
    const shelf = await harness.open(named("library-reading"), "phone", "light", "nothing-to-read");
    try {
      const empty = shelf.locator(".empty");
      await empty.waitFor();
      expect(await empty.textContent()).not.toMatch(/drop|extension/i);
      await empty.getByRole("button", { name: "Add a link or a file" }).waitFor();
    } finally {
      await shelf.close();
    }
  });

  it("stands each link's choice in one column, and frames a place to drop files only where files are dropped", async () => {
    for (const size of ["desktop", "tablet", "phone"] as const) {
      const page = await harness.open(named("add-links"), size, "light", "ready");
      try {
        const dialog = page.getByRole("dialog", { name: "Add to your Library" });
        await dialog.locator(".link-plan-row select").first().waitFor();
        const drawn = await dialog.evaluate((el) => {
          const box = (node: Element) => {
            const rect = node.getBoundingClientRect();
            return {
              left: Math.round(rect.left),
              right: Math.round(rect.right),
              top: Math.round(rect.top),
              bottom: Math.round(rect.bottom),
              width: Math.round(rect.width),
              height: Math.round(rect.height),
            };
          };
          const area = el.querySelector(".drop-area") as HTMLElement;
          return {
            rows: [...el.querySelectorAll(".link-plan-row:not(.is-kept)")].map((row) => ({
              row: box(row),
              link: box(row.querySelector(".link-plan-link") as Element),
              choice: box(row.querySelector("select") as Element),
            })),
            area: {
              words: (area.textContent ?? "").trim(),
              frame: getComputedStyle(area).borderTopStyle,
              button: box(area.querySelector(".upload") as Element),
            },
          };
        });
        expect(drawn.rows.length, size).toBe(3);
        // One column of choices, whatever each says: the longest once fell under its link while
        // the others stood beside theirs.
        expect(new Set(drawn.rows.map((row) => row.choice.left)).size, size).toBe(1);
        expect(new Set(drawn.rows.map((row) => row.choice.width)).size, size).toBe(1);
        for (const { row, link, choice } of drawn.rows) {
          expect(choice.right, size).toBeLessThanOrEqual(row.right);
          if (size === "phone") {
            // Under its link, and as wide as the dialog's fields.
            expect(choice.top, size).toBeGreaterThanOrEqual(link.bottom);
            expect(choice.width, size).toBe(row.width);
          } else {
            // Beside its link, which keeps a readable share of the row.
            expect(choice.left, size).toBeGreaterThanOrEqual(link.right);
            expect(choice.top, size).toBeLessThan(link.bottom);
            expect(link.width, size).toBeGreaterThanOrEqual(150);
          }
        }
        if (size === "desktop") {
          expect(drawn.area.frame).toBe("dashed");
          expect(drawn.area.words).toBe("Drop PDF, EPUB or text files here, or choose files");
        } else {
          // Nothing is dropped on a touch screen: one button, as tall as the others there.
          expect(drawn.area.frame, size).toBe("none");
          expect(drawn.area.words, size).toBe("Choose PDF, EPUB or text files");
          expect(drawn.area.button.height, size).toBeGreaterThanOrEqual(40);
        }
      } finally {
        await page.close();
      }
    }
  });
});

describe("Search takes what is typed right after its shortcut (#880)", () => {
  it("has the whole word in its field, and opens nothing else", async ({ expect }) => {
    const page = await harness.open(named("library-reading"), "desktop", "light", "ready");
    try {
      // Every letter here is a shortcut of the Library, or Add's.
      await page.keyboard.type("/xenna");
      await page.waitForURL("**/search**");
      const field = page.getByRole("searchbox");
      await expect.poll(() => field.inputValue()).toBe("xenna");
      expect(await page.getByRole("dialog").count()).toBe(0);
      expect(await field.evaluate((el) => el === document.activeElement)).toBe(true);
    } finally {
      await page.close();
    }
  });
});
