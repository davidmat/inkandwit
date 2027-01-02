// @vitest-environment node
/** What the design reviews measured of the Encyclopedia (see `kit.ts`), kept from slipping back. */

import { pageWords } from "@library/reader/page";
import type { Page } from "playwright";
import { describe, expect, it } from "vitest";
import { PAGE } from "../../screens/encyclopedia/fixtures.ts";
import { designHarness, named } from "./kit.ts";

const harness = designHarness(5223);

describe("an Encyclopedia page keeps the member's own in reach (#366)", () => {
  // The harness's Topic page: forty items filed under it, and thirty sources in eight items.
  it("puts the comment box straight under the text, whatever the Topic holds", async () => {
    for (const size of ["desktop", "phone"] as const) {
      const page = await harness.open(named("encyclopedia-topic"), size, "light", "ready");
      try {
        const at = await page.evaluate(() => {
          const box = (selector: string) =>
            (document.querySelector(selector) as Element).getBoundingClientRect();
          return {
            cited: new Set(
              [...document.querySelectorAll(".page-body sup.cite")].map((mark) => mark.textContent),
            ).size,
            all: document.querySelector(".topic-items > button")?.textContent,
            text: box(".page-body").bottom,
            form: box('form[aria-label="New comment"]').top,
            items: box(".topic-items").top,
            screen: window.innerHeight,
          };
        });
        expect(at.cited, size).toBe(30);
        expect(at.all, size).toBe("Show all 40");
        // "Within one screen of the end of the text": it is the next thing after it.
        expect(at.form - at.text, size).toBeGreaterThanOrEqual(0);
        expect(at.form - at.text, size).toBeLessThan(80);
        expect(at.items, size).toBeGreaterThan(at.form);
      } finally {
        await page.close();
      }
    }
  });

  it("shows Your notes in the rail without scrolling it, and each source once", async () => {
    const page = await harness.open(named("encyclopedia-topic"), "desktop", "light", "ready");
    try {
      const rail = await page.evaluate(() => {
        const aside = document.querySelector(".reader-rail") as HTMLElement;
        const notes = aside.querySelector('[aria-label="Your notes"]') as HTMLElement;
        const titles = [...aside.querySelectorAll(".source-title")].map((t) => t.textContent);
        return {
          scrolled: aside.scrollTop,
          top: aside.getBoundingClientRect().top,
          // What of the rail is on the screen before anything is scrolled.
          bottom: Math.min(aside.getBoundingClientRect().bottom, window.innerHeight),
          notes: notes.getBoundingClientRect().top,
          notesEnd: notes.getBoundingClientRect().bottom,
          written: notes.querySelectorAll(".note-body").length,
          sections: [...aside.children].map((child) => child.getAttribute("aria-label")),
          titles,
          passages: aside.querySelectorAll(".source-groups details li").length,
          open: aside.querySelectorAll(".source-groups details[open]").length,
        };
      });
      expect(rail.scrolled).toBe(0);
      expect(rail.written).toBe(2);
      expect(rail.notes).toBeGreaterThanOrEqual(rail.top);
      expect(rail.notesEnd).toBeLessThanOrEqual(rail.bottom);
      expect(rail.sections.slice(0, 5)).toEqual([
        "Contents",
        "Related pages",
        "Your notes",
        "Comments",
        "Sources",
      ]);
      // Thirty sources in eight items: eight entries, the passages folded under their count.
      expect(rail.titles).toHaveLength(8);
      expect(new Set(rail.titles).size).toBe(8);
      expect(rail.passages).toBe(22);
      expect(rail.open).toBe(0);
    } finally {
      await page.close();
    }
  });
});

describe("the Encyclopedia's home shows the Encyclopedia (#377)", () => {
  // The harness's home: seven changed pages, the first of them changed five times this week, and
  // two Topics, which do not fill a row of tiles.
  it("leads with what the changed pages say, each page once", async () => {
    for (const size of ["desktop", "phone"] as const) {
      const page = await harness.open(named("encyclopedia"), size, "light", "ready");
      try {
        const home = await page.evaluate(() => {
          const top = (el: Element | null | undefined) => el?.getBoundingClientRect().top ?? -1;
          const bottom = (el: Element | null | undefined) =>
            el?.getBoundingClientRect().bottom ?? -1;
          const recent = document.querySelector('section[aria-label="Recent changes"]') as Element;
          const earlier = document.querySelector('section[aria-label="Earlier changes"]');
          const topics = document.querySelector('section[aria-label="Topics"] .tiles') as Element;
          const tiles = [...recent.querySelectorAll(".tiles > li")];
          // What the phone's bars leave of the first screen.
          const bar = document.querySelector(".tabbar");
          const floor =
            bar && getComputedStyle(bar).display !== "none" ? top(bar) : window.innerHeight;
          return {
            sections: [...document.querySelectorAll(".content section > h2")].map(
              (heading) => heading.textContent,
            ),
            said: tiles.map((tile) => tile.querySelector(".summary")?.textContent ?? ""),
            saidOnFirstScreen: tiles.filter(
              (tile) => bottom(tile.querySelector(".summary")) < floor,
            ).length,
            titles: [...recent.querySelectorAll(".tile-title")]
              .concat([...(earlier?.querySelectorAll(".item-title") ?? [])])
              .map((title) => title.textContent),
            first: tiles[0]?.querySelector(".meta")?.textContent,
            // A tile's sentence starts under its name, and its last line stands on the tile's foot.
            gaps: tiles.map(
              (tile) => top(tile.querySelector(".summary")) - bottom(tile.querySelector("a")),
            ),
            feet: tiles.map((tile) =>
              Math.round(bottom(tile) - bottom(tile.querySelector(".meta"))),
            ),
            // The rule under a grid of tiles runs as far as the rule above it.
            ruled: getComputedStyle(topics).borderBottomWidth,
            lastTile: bottom(topics.lastElementChild) - bottom(topics),
          };
        });
        expect(home.sections, size).toEqual(["Recent changes", "Topics", "Earlier changes"]);
        expect(home.said, size).toHaveLength(6);
        // "The home shows text from at least three pages": here, before anything is scrolled.
        expect(home.said.filter((text) => text.length > 20).length, size).toBe(6);
        expect(home.saidOnFirstScreen, size).toBeGreaterThanOrEqual(3);
        // "A page revised five times in a day takes one row."
        expect(new Set(home.titles).size, size).toBe(home.titles.length);
        expect(home.titles, size).toHaveLength(7);
        // The count's spaces are the kind that hold, so the line never breaks inside it (#387).
        expect(home.first, size).toContain("5\u00a0changes\u00a0this\u00a0week");
        for (const gap of home.gaps) {
          expect(gap, size).toBeGreaterThanOrEqual(0);
          expect(gap, size).toBeLessThanOrEqual(12);
        }
        expect(new Set(home.feet).size, `${size}: ${home.feet.join(" ")}`).toBe(1);
        expect(home.ruled, size).toBe("1px");
        expect(home.lastTile, size).toBeCloseTo(0, 0);
        // A grid of tiles is clipped above its first row and under its last, where its rules are.
        // The ring of a link that has the keyboard must lie inside that: a tile's padding is its
        // room, in the first row and the last.
        const rings = await page.evaluate(() => {
          let least = Number.POSITIVE_INFINITY;
          let controls = 0;
          for (const grid of document.querySelectorAll(".cards.tiles")) {
            const style = getComputedStyle(grid);
            for (const control of grid.querySelectorAll<HTMLElement>("a[href], button")) {
              control.focus({ focusVisible: true } as FocusOptions);
              const ring = getComputedStyle(control);
              if (ring.outlineStyle === "none") continue;
              const reach = parseFloat(ring.outlineWidth) + parseFloat(ring.outlineOffset);
              // Read after the focus, which may have scrolled the page.
              const box = grid.getBoundingClientRect();
              const at = control.getBoundingClientRect();
              controls += 1;
              least = Math.min(
                least,
                at.top - reach - (box.top + parseFloat(style.borderTopWidth)),
                box.bottom - parseFloat(style.borderBottomWidth) - (at.bottom + reach),
              );
            }
          }
          return { controls, least };
        });
        expect(rings.controls, size).toBeGreaterThanOrEqual(8);
        expect(rings.least, size).toBeGreaterThanOrEqual(2);
      } finally {
        await page.close();
      }
    }
  });
});

describe("a comment on a passage (#928)", () => {
  /** Selects from the first word of a paragraph with two citations to its end, as a pull would. */
  const select = (page: Page) =>
    page
      .locator(".page-body p")
      .nth(2)
      .evaluate((block) => {
        getSelection()?.selectAllChildren(block);
      });
  const sent = (page: Page) =>
    page.evaluate(() => JSON.parse(localStorage.getItem("screens.comment") ?? "{}"));

  it("finds a passage over several cited sentences again in the page's words", async ({
    expect,
  }) => {
    const page = await harness.open(named("encyclopedia-page"), "desktop", "light", "ready");
    try {
      // A triple press, as a member makes it: it runs to the start of the next block.
      const cited = page.locator(".page-body p").nth(2);
      expect(await cited.locator("sup.cite").count()).toBeGreaterThan(1);
      await cited.click({ clickCount: 3, position: { x: 30, y: 10 } });
      const panel = page.getByRole("toolbar", { name: "Selection" });
      await panel.waitFor();
      const gap = await panel.evaluate((element) => {
        const lines = [...(getSelection()?.getRangeAt(0).getClientRects() ?? [])];
        const box = element.getBoundingClientRect();
        return Math.min(
          ...lines.map((line) => Math.max(box.top - line.bottom, line.top - box.bottom)),
        );
      });
      expect(gap).toBeLessThan(20);
      await panel.getByRole("button", { name: "Comment on this passage" }).click();
      const field = page.getByPlaceholder(/What should the Librarian know/);
      expect(await field.evaluate((element) => element === document.activeElement)).toBe(true);
      expect(await panel.count()).toBe(0);
      await field.fill("Is this still so?");
      await page.getByRole("button", { name: "Send to the Librarian" }).click();
      await expect.poll(() => sent(page)).toHaveProperty("passage");
      const { passage } = await sent(page);
      const words = pageWords(PAGE.body);
      // What the API asks to call a comment anchored, with what stands around it.
      expect(words).toContain(passage.quote);
      expect(words).toContain(`${passage.prefix}${passage.quote}${passage.suffix}`);
      // (A number that cannot be selected would end a triple press at the first citation.)
      expect(passage.quote.split(". ").length).toBeGreaterThan(1);
    } finally {
      await page.close();
    }
  });

  it("takes a selection made by a finger, with the panel clear of the system's menu", async ({
    expect,
  }) => {
    const page = await harness.open(named("encyclopedia-page"), "phone", "light", "ready");
    try {
      // The finger comes down and the browser selects: no mouse or key event follows.
      await page.locator(".page-body p").first().dispatchEvent("pointerdown", {
        pointerType: "touch",
        bubbles: true,
      });
      await select(page);
      const panel = page.getByRole("toolbar", { name: "Selection" });
      await panel.waitFor();
      expect(await panel.evaluate((element) => element.classList.contains("unanchored"))).toBe(
        true,
      );
      const quoted = await page
        .getByRole("form", { name: "New comment" })
        .locator("q")
        .textContent();
      expect(pageWords(PAGE.body)).toContain(quoted);
    } finally {
      await page.close();
    }
  });
});

describe("an Encyclopedia page, a draft and Search, screen by screen (#469)", () => {
  it("draws a button as wide as its words, a note as a row with one menu, and a title that is never cut", async () => {
    // A note of the owner's on a page: its words and one More menu, as a note is in the reader.
    for (const size of ["desktop", "phone"] as const) {
      const page = await harness.open(named("encyclopedia-topic"), size, "light", "ready");
      try {
        const drawn = await page.evaluate(() => {
          const rows = [
            ...document.querySelectorAll<HTMLElement>('[aria-label="Notes on this page"] > li'),
          ];
          const send = document.querySelector<HTMLElement>(".comment-form > button");
          const form = send?.parentElement;
          const reply = document.querySelector<HTMLElement>(".comments .reply");
          const field = reply?.querySelector("input")?.getBoundingClientRect();
          const button = reply?.querySelector("button")?.getBoundingClientRect();
          return {
            buttons: rows.map((row) =>
              [...row.querySelectorAll("button")].map((b) => b.getAttribute("aria-label")),
            ),
            send: Math.round(send?.getBoundingClientRect().width ?? 0),
            form: Math.round(form?.getBoundingClientRect().width ?? 0),
            // The reply's field and its button: one line, their middles together, 8 apart.
            apart: field && button ? Math.round(button.left - field.right) : -1,
            middles:
              field && button
                ? Math.abs(field.top + field.height / 2 - (button.top + button.height / 2))
                : 99,
            end:
              reply && button ? Math.round(reply.getBoundingClientRect().right - button.right) : 99,
          };
        });
        expect(drawn.buttons.length, size).toBeGreaterThan(0);
        for (const buttons of drawn.buttons) expect(buttons, size).toEqual(["More for this note"]);
        // The pass found "Send to the Librarian" as wide as its box, like a field with no frame.
        expect(drawn.send, size).toBeGreaterThan(100);
        expect(drawn.send, size).toBeLessThan(drawn.form / 2 + 40);
        expect(drawn.apart, size).toBe(8);
        expect(drawn.middles, size).toBeLessThanOrEqual(1);
        expect(drawn.end, size).toBe(0);
      } finally {
        await page.close();
      }
    }

    // A draft's title is all there at every width: it wraps where it was cut at the field's end.
    for (const size of ["desktop", "tablet-landscape", "tablet", "phone"] as const) {
      const page = await harness.open(named("draft"), size, "light", "ready");
      try {
        const drawn = await page.evaluate(() => {
          const title = document.querySelector<HTMLTextAreaElement>("textarea.title-input");
          const mark = [...document.querySelectorAll<HTMLElement>("button")].find(
            (button) => button.textContent?.trim() === "Mark published",
          );
          return {
            cut: title
              ? title.scrollHeight > title.clientHeight || title.scrollWidth > title.clientWidth
              : true,
            tall: Math.round(title?.getBoundingClientRect().height ?? 0),
            mark: Math.round(mark?.getBoundingClientRect().width ?? 0),
          };
        });
        expect(drawn.cut, size).toBe(false);
        if (size !== "desktop") expect(drawn.tall, size).toBeGreaterThanOrEqual(44);
        // The title of the demo draft is two lines beside the sources on a tablet on its side.
        if (size === "tablet-landscape") expect(drawn.tall).toBeGreaterThan(80);
        expect(drawn.mark, size).toBeGreaterThan(90);
        expect(drawn.mark, size).toBeLessThan(160);
      } finally {
        await page.close();
      }
    }
  });
});

describe("the Encyclopedia finds a page by its name (#387)", () => {
  it("finds as it is typed, keeps what was typed for the way back, and goes into the text on Enter", async ({
    expect,
  }) => {
    const page = await harness.open(named("encyclopedia"), "desktop", "light", "ready");
    try {
      const field = page.getByRole("searchbox", { name: "Search the Encyclopedia" });
      await field.waitFor();
      // The review found a second Search button beside the app's own.
      expect(await page.locator("main").getByRole("button", { name: "Search" }).count()).toBe(0);
      const entries = await page.evaluate(() => history.length);
      await field.pressSequentially("agent");
      const found = page.getByRole("list", { name: "Pages found" });
      await expect
        .poll(() => found.getByRole("link").allTextContents())
        .toEqual(["Agent scaffolding", "AI agents"]);
      // What is typed is in the address, in place of the entry: five letters, no five steps back.
      await expect.poll(() => new URL(page.url()).search).toBe("?find=agent");
      expect(await page.evaluate(() => history.length)).toBe(entries);
      expect(await field.inputValue()).toBe("agent");
      // A page found and left again: the way back returns to what was found.
      await found.getByRole("link", { name: "Agent scaffolding" }).click();
      await page.getByRole("heading", { level: 1, name: "Agent scaffolding" }).waitFor();
      await page.goBack();
      await expect
        .poll(() => found.getByRole("link").allTextContents())
        .toEqual(["Agent scaffolding", "AI agents"]);
      expect(await field.inputValue()).toBe("agent");
      // Enter searches what the pages say, in the app: the page is not loaded again.
      await page.evaluate(() => Object.assign(window, { stayed: true }));
      await field.press("Enter");
      await expect.poll(() => new URL(page.url()).pathname).toBe("/search");
      expect(new URL(page.url()).search).toBe("?kind=page&q=agent");
      expect(await page.evaluate(() => (window as { stayed?: boolean }).stayed)).toBe(true);
      // Words the router reads as something else arrive in Search as they were typed: a phrase
      // in quotes kept neither its quotes on that way, and 1e3 came out as 1000.
      for (const words of ['"agent undo"', "1e3"]) {
        await page.goBack();
        await field.fill(words);
        await field.press("Enter");
        await expect.poll(() => new URL(page.url()).pathname).toBe("/search");
        const asked = page.getByRole("searchbox", { name: "Search the library" });
        await expect.poll(() => asked.inputValue(), { message: words }).toBe(words);
      }
    } finally {
      await page.close();
    }
  });

  it("keeps the kinds on one row on a phone, the chosen one in sight, and the page no wider", async () => {
    for (const name of ["encyclopedia", "encyclopedia-kind"]) {
      const page = await harness.open(named(name), "phone", "light", "ready");
      try {
        const row = page.getByRole("navigation", { name: "Kinds of page" });
        await row.waitFor();
        const drawn = await row.evaluate((el) => {
          const around = el.getBoundingClientRect();
          const chips = [...el.querySelectorAll("a")].map((chip) => chip.getBoundingClientRect());
          const chosen = el.querySelector('[aria-current="page"]')?.getBoundingClientRect();
          return {
            tops: [...new Set(chips.map((chip) => Math.round(chip.top)))].length,
            chips: chips.length,
            scrolls: el.scrollWidth > el.clientWidth,
            height: Math.round(around.height),
            chosenInSight: chosen ? chosen.left >= 0 && chosen.right <= innerWidth : false,
            pageTooWide: document.documentElement.scrollWidth - innerWidth,
          };
        });
        // The review counted eight chips in three rows over the first page.
        expect(drawn.chips, name).toBe(8);
        expect(drawn.tops, name).toBe(1);
        expect(drawn.scrolls, name).toBe(true);
        expect(drawn.height, name).toBeLessThanOrEqual(48);
        expect(drawn.chosenInSight, name).toBe(true);
        expect(drawn.pageTooWide, name).toBeLessThanOrEqual(0);
      } finally {
        await page.close();
      }
    }
  });
});
