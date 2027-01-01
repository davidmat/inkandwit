// @vitest-environment node
/** What the design reviews measured of Chat, the Bulletin and the activity log (see `kit.ts`), kept from slipping back. */
import type { Page } from "playwright";
import { describe, expect, it } from "vitest";
import { designHarness, named } from "./kit.ts";

const harness = designHarness(5225);

describe("the Bulletin quiets down (#367)", () => {
  // The harness's board is a second visit: its two newest cards are new, the others were seen.
  const board = (page: Page) =>
    page.evaluate(() => {
      const cards = [...document.querySelectorAll(".bulletin-board > .bulletin-card")];
      return {
        cards: cards.length,
        framed: cards
          .map((card, i) => ({ i, style: getComputedStyle(card) }))
          .filter(
            ({ style }) =>
              Number.parseFloat(style.borderLeftWidth) > 0 ||
              Number.parseFloat(style.borderTopWidth) > 1,
          )
          .map(({ i }) => i),
        offsets: cards.filter((card) => getComputedStyle(card).boxShadow !== "none").length,
        dots: cards.map((card) => card.querySelector(".new-dot") !== null),
        filled: cards.map(
          (card) => [...card.querySelectorAll("button.primary")].map((b) => b.textContent)[0],
        ),
      };
    });

  it("frames the newest card alone, and counts a card as new only until the board has shown it", async ({
    expect,
  }) => {
    const page = await harness.open(named("bulletin"), "desktop", "light", "ready");
    try {
      const badge = page.locator('.sidebar a.sub[href="/bulletin"]');
      expect((await badge.textContent())?.replace(/\s+/g, " ").trim()).toBe("Bulletin 2 new");
      // One list on hairlines; the review counted a frame for each of 11 cards.
      const first = await board(page);
      expect(first.cards).toBe(5);
      expect(first.framed).toEqual([0]);
      expect(first.offsets).toBe(1);
      expect(first.dots).toEqual([true, true, false, false, false]);
      // A filled button decides something; Noted only says a card was read.
      expect(first.filled).toEqual([
        undefined,
        "Show the answer",
        undefined,
        "Accept",
        "Add to the Collection",
      ]);
      // The board showed its new cards for a moment: the sidebar counts none, and the board
      // keeps its dots while it is being read.
      await expect
        .poll(async () => (await badge.textContent())?.trim(), { timeout: 10_000 })
        .toBe("Bulletin");
      expect((await board(page)).dots).toEqual(first.dots);
      // The next reading of the board has nothing new, and so nothing framed.
      await page.getByRole("link", { name: "History" }).click();
      await page.locator(".bulletin-card[data-outcome]").first().waitFor();
      const past = await board(page);
      expect(past.framed).toEqual([]);
      await page.getByRole("link", { name: "Board", exact: true }).click();
      await page.locator('.bulletin-card[data-state="seen"]').first().waitFor();
      const second = await board(page);
      expect(second.cards).toBe(5);
      expect(second.dots).toEqual([false, false, false, false, false]);
      expect(second.framed).toEqual([]);
      expect(second.offsets).toBe(0);
    } finally {
      await page.close();
    }
  });

  it("keeps a card's two quiet words together where its actions wrap on a phone", async () => {
    const page = await harness.open(named("bulletin"), "phone", "light", "ready");
    try {
      const exits = await page.evaluate(() =>
        [...document.querySelectorAll(".bulletin-board .card-exits")].map((exits) => {
          const words = [...exits.children].map((word) => word.getBoundingClientRect());
          const row = (exits.parentElement as Element).getBoundingClientRect();
          const style = getComputedStyle(exits.parentElement as Element);
          return {
            words: words.length,
            tops: new Set(words.map((word) => Math.round(word.top))).size,
            // The words end where the card's text ends, give or take a word's own padding.
            gap: Math.round(
              row.right - Number.parseFloat(style.paddingRight) - (words.at(-1)?.right ?? 0),
            ),
          };
        }),
      );
      expect(exits.map((e) => e.words)).toEqual([1, 2, 1, 2, 2]);
      for (const e of exits) {
        expect(e.tops, "Discuss and Dismiss are on one line").toBe(1);
        expect(Math.abs(e.gap), "at the end of the row").toBeLessThanOrEqual(6);
      }
    } finally {
      await page.close();
    }
  });
});

describe("the activity log is read by day and by place (#369)", () => {
  // The harness's log is three days: a morning's ten revisions of one page around an item's
  // change, then yesterday and the day before.
  const log = (page: Page) =>
    page.evaluate(() =>
      [...document.querySelectorAll(".activity-day")].map((day) => ({
        label: day.querySelector(".day-label")?.textContent,
        rows: [...day.querySelectorAll(":scope > .activity-rows > .activity-row")].map(
          (row) => row.querySelector(".activity-summary")?.textContent,
        ),
      })),
    );

  it("takes one row for a day's ten revisions of one page, and finds an item's change by its place", async ({
    expect,
  }) => {
    const page = await harness.open(named("activity"), "desktop", "light", "ready");
    try {
      // The review found a row for each revision: the first 50 rows were almost all upkeep.
      const all = await log(page);
      expect(all.map((day) => day.label)).toEqual(["Today", "Yesterday", "Monday, December 7"]);
      expect(all.map((day) => day.rows.length)).toEqual([4, 3, 2]);
      expect(all[0]?.rows.filter((row) => row === "Revised “Agent scaffolding”")).toHaveLength(1);
      const fold = page.locator(".activity-fold");
      expect(await fold.count()).toBe(1);
      expect(await fold.locator(":scope > .grow > .meta").textContent()).toMatch(/^10 times, /);
      // Each of the ten is still there, with its own reason and Undo, when asked for.
      const each = fold.getByRole("list", { name: "Each: Revised “Agent scaffolding”" });
      expect(await each.isVisible()).toBe(false);
      await fold.locator("summary").click();
      expect(await each.getByRole("button", { name: /^Undo: / }).count()).toBe(10);
      // A change to an item, without paging past the Encyclopedia's upkeep.
      await page.getByRole("button", { name: "Library", exact: true }).click();
      await expect
        .poll(async () => (await log(page)).flatMap((day) => day.rows))
        .toEqual([
          "Archived “Ten predictions for the browser in 2027”",
          "Saved “Notes on the new MCP authorization spec”",
          "Tagged 3 items “local-first”",
          "Moved “A field guide to sync engines” to the Archive",
          "Merged Topic “LLM agents” into “AI agents”",
        ]);
      await page.getByRole("combobox", { name: "By" }).selectOption("assistant");
      await expect
        .poll(async () => (await log(page)).flatMap((day) => day.rows))
        .toEqual(["Saved “Notes on the new MCP authorization spec”"]);
    } finally {
      await page.close();
    }
  });

  it("gives a change its time and its reason on a phone, with Undo beside them", async () => {
    const page = await harness.open(named("activity"), "phone", "light", "ready");
    try {
      const rows = await page.evaluate(() =>
        [...document.querySelectorAll(".activity-day > .activity-rows > .activity-row")].map(
          (row) => {
            const box = row.getBoundingClientRect();
            const undo = row.querySelector(":scope > button")?.getBoundingClientRect();
            const text = (row.querySelector(".grow") as Element).getBoundingClientRect();
            return {
              time: row.querySelector(":scope > .grow > .meta time")?.textContent ?? null,
              wide: row.scrollWidth > row.clientWidth,
              beside: undo ? undo.left >= text.right - 1 && undo.right <= box.right + 1 : null,
            };
          },
        ),
      );
      expect(rows).toHaveLength(9);
      // Every row of one change says when; the row of ten says between when.
      expect(rows.filter((row) => row.time !== null)).toHaveLength(8);
      expect(rows.some((row) => row.wide)).toBe(false);
      expect(rows.filter((row) => row.beside === false)).toEqual([]);
    } finally {
      await page.close();
    }
  });
});

describe("Chat and the Bulletin say a thing once (#388)", () => {
  it("says a day once over its messages, and keeps who and when on one line", async () => {
    for (const size of ["desktop", "phone"] as const) {
      const page = await harness.open(named("chat"), size, "light", "ready");
      try {
        const list = page.getByRole("list", { name: "Conversation" });
        await list.getByRole("listitem").first().waitFor();
        // The review found a full date and time on every message and no day anywhere.
        expect(await list.getByRole("heading", { level: 2 }).allTextContents(), size).toEqual([
          "Yesterday",
          "Today",
        ]);
        const heads = await list.locator(".chat-author").evaluateAll((all) =>
          all.map((head) => ({
            name: head.querySelector("strong")?.textContent ?? "",
            when: head.querySelector("time")?.textContent ?? "",
            height: head.getBoundingClientRect().height,
            line: Number.parseFloat(getComputedStyle(head).lineHeight),
          })),
        );
        expect(heads.length, size).toBe(6);
        for (const head of heads) {
          expect(head.when, `${size}: ${head.name}`).toMatch(/^\d{1,2}:\d{2} [AP]M$/);
          // "The browser's agent (WebMCP)" pushed its time under it on a phone.
          expect(head.height, `${size}: ${head.name}`).toBeLessThan(head.line * 1.5);
        }
      } finally {
        await page.close();
      }
    }
  });

  it("lists a source of an answer on one line, however long its title", async () => {
    const page = await harness.open(named("chat"), "phone", "light", "ready");
    try {
      const sources = page.getByRole("list", { name: "Sources" }).first();
      const row = sources.getByRole("listitem").nth(1);
      await row.waitFor();
      const before = await row.evaluate((li) => li.getBoundingClientRect().height);
      // The review found a long title on three underlined lines.
      const drawn = await row.evaluate((li) => {
        const link = li.querySelector("a") as HTMLAnchorElement;
        link.textContent =
          "A title that goes on for much longer than a phone is wide, as the titles of saved articles often do";
        const count = li.querySelector("small") as HTMLElement;
        return {
          height: li.getBoundingClientRect().height,
          cut: link.scrollWidth > link.clientWidth,
          // What is counted beside the title stays whole, and inside the row.
          countWhole: count.scrollWidth <= count.clientWidth,
          countInside: count.getBoundingClientRect().right <= li.getBoundingClientRect().right + 1,
          tooWide: document.documentElement.scrollWidth - innerWidth,
        };
      });
      expect(drawn.height).toBe(before);
      expect(drawn.cut).toBe(true);
      expect(drawn.countWhole).toBe(true);
      expect(drawn.countInside).toBe(true);
      expect(drawn.tooWide).toBeLessThanOrEqual(0);
    } finally {
      await page.close();
    }
  });

  it("grows the field with what is written in it, to a ceiling, with no grip to drag", async () => {
    for (const size of ["desktop", "phone"] as const) {
      const page = await harness.open(named("chat"), size, "light", "ready");
      try {
        const field = page.getByLabel("Message the Librarian");
        await field.waitFor();
        const height = () => field.evaluate((el) => Math.round(el.getBoundingClientRect().height));
        const one = await height();
        // One line to begin with, as tall as the Send button beside it or a finger needs.
        expect(one, size).toBeLessThanOrEqual(48);
        expect(await field.evaluate((el) => getComputedStyle(el).resize), size).toBe("none");
        await field.fill("one\ntwo\nthree\nfour");
        const four = await height();
        expect(four, size).toBeGreaterThan(one + 40);
        // Nothing written is hidden while it fits under the ceiling.
        expect(
          await field.evaluate((el) => el.scrollHeight - el.clientHeight),
          size,
        ).toBeLessThanOrEqual(1);
        // Past the ceiling the field scrolls, and the conversation keeps its room.
        await field.fill(Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n"));
        const full = await height();
        const window = page.viewportSize()?.height ?? 0;
        expect(full, size).toBeLessThanOrEqual(Math.min(window * 0.4, 15 * 16) + 1);
        expect(await field.evaluate((el) => el.scrollHeight > el.clientHeight), size).toBe(true);
        await field.fill("");
        expect(await height(), size).toBe(one);
      } finally {
        await page.close();
      }
    }
  });

  it("keeps a card's actions on one row on a phone, and an Acquisition's title in its row's middle", async () => {
    for (const name of ["bulletin", "bulletin-recall-answer"]) {
      const page = await harness.open(named(name), "phone", "light", "ready");
      try {
        await page.locator(".bulletin-card .row-actions").first().waitFor();
        const rows = await page.locator(".bulletin-card").evaluateAll((cards) =>
          cards.map((card) => {
            const actions = [
              ...card.querySelectorAll(".row-actions button, .row-actions a"),
            ] as HTMLElement[];
            const middles = actions.map((action) => {
              const box = action.getBoundingClientRect();
              return Math.round(box.top + box.height / 2);
            });
            return {
              kind: card.getAttribute("aria-label"),
              words: actions.map((action) => action.textContent?.trim()),
              spread: middles.length ? Math.max(...middles) - Math.min(...middles) : 0,
            };
          }),
        );
        expect(rows.length, name).toBeGreaterThanOrEqual(5);
        // The review found Dismiss on a line of its own under a recall card's answer.
        expect(
          rows.filter((row) => row.spread > 4).map((row) => `${row.kind}: ${row.words.join(", ")}`),
          name,
        ).toEqual([]);
        if (name === "bulletin") {
          const acquisition = rows.find((row) => row.kind === "Acquisition");
          expect(acquisition?.words).toEqual(["Accept", "Decline", "Discuss", "Dismiss"]);
          const title = await page
            .locator(".bulletin-card > .item-row")
            .first()
            .evaluate((row) => {
              const text = document.createRange();
              text.selectNodeContents(row.querySelector("a") as HTMLAnchorElement);
              const words = text.getBoundingClientRect();
              const around = row.getBoundingClientRect();
              return { above: words.top - around.top, below: around.bottom - words.bottom };
            });
          expect(Math.abs(title.above - title.below)).toBeLessThanOrEqual(2);
        }
      } finally {
        await page.close();
      }
    }
  });
});
