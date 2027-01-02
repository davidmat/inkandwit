// @vitest-environment node
/** What the design reviews measured of the Library and its Collections (see `kit.ts`), kept from slipping back. */
import type { Page } from "playwright";
import { describe, expect, it } from "vitest";
import { designHarness, named, parse, THEMES, token } from "./kit.ts";

const harness = designHarness(5220);

describe("a row's More menu on a phone (#370)", () => {
  /** Where the open menu's items are, and whether a tap at each one's middle reaches it. */
  const measure = (page: Page) =>
    page.evaluate(() => {
      const edge = (selector: string, side: "top" | "bottom") =>
        document.querySelector(selector)?.getBoundingClientRect()[side] ?? null;
      const menu = document.querySelector(".menu-items");
      return {
        side: menu?.getAttribute("data-side") ?? null,
        clearTop: edge(".topbar", "bottom") ?? 0,
        clearBottom: edge(".tabbar", "top") ?? window.innerHeight,
        items: [...(menu?.querySelectorAll("button, a") ?? [])].map((item) => {
          const box = item.getBoundingClientRect();
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          return {
            label: (item.textContent ?? "").trim(),
            top: box.top,
            bottom: box.bottom,
            reached: hit === item || item.contains(hit),
          };
        }),
      };
    });

  it("opens upward on the last row, with every item in reach above the tab bar", async () => {
    const page = await harness.open(named("library-reading"), "phone", "light", "ready");
    try {
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await page
        .getByRole("button", { name: /^More for / })
        .last()
        .click();
      await page.locator(".menu-items").waitFor();
      const menu = await measure(page);
      expect(menu.side).toBe("above");
      expect(menu.items.length).toBeGreaterThan(2);
      for (const item of menu.items) {
        expect(item.top, `${item.label} is under the top bar`).toBeGreaterThanOrEqual(
          menu.clearTop,
        );
        expect(item.bottom, `${item.label} is above the tab bar`).toBeLessThanOrEqual(
          menu.clearBottom,
        );
        expect(item.reached, `${item.label} can be tapped`).toBe(true);
      }
    } finally {
      await page.close();
    }
  });

  it("still opens downward where there is room", async () => {
    const page = await harness.open(named("library-reading"), "phone", "light", "ready");
    try {
      await page
        .getByRole("button", { name: /^More for / })
        .first()
        .click();
      await page.locator(".menu-items").waitFor();
      const menu = await measure(page);
      expect(menu.side).toBe("below");
      for (const item of menu.items) expect(item.reached, `${item.label} can be tapped`).toBe(true);
    } finally {
      await page.close();
    }
  });
});

describe("Up next says why (#365)", () => {
  it("shows each reason whole on a phone's card, and never repeats one", async () => {
    // The demo's reasons are the sentences the API writes (`score()` in apps/api/src/review.ts),
    // so one that grew past a card's two lines would be cut here as it would be in use.
    for (const size of ["phone", "tablet"] as const) {
      const page = await harness.open(named("library-reading"), size, "light", "ready");
      try {
        const reasons = await page.evaluate(() =>
          [...document.querySelectorAll(".up-next-list small.meta")].map((reason) => ({
            text: reason.textContent ?? "",
            cut: reason.scrollHeight > reason.clientHeight + 1,
          })),
        );
        expect(reasons.length, size).toBeGreaterThan(2);
        expect(
          reasons.filter((reason) => reason.cut).map((reason) => reason.text),
          size,
        ).toEqual([]);
        expect(new Set(reasons.map((reason) => reason.text)).size, size).toBe(reasons.length);
      } finally {
        await page.close();
      }
    }
  });
});

describe("the Library's states keep their place (#382)", () => {
  it("keeps the tabs' counts and Up next's room when it is opened again while it loads", async () => {
    for (const size of ["desktop", "tablet", "phone"] as const) {
      // Up next settles after it is drawn: on CI the block was 38 pixels shorter once its fonts
      // had arrived, and the place kept the first height. Here it is drawn 37 pixels taller than
      // it will be, by a rule that goes once the page is there.
      const page = await harness.open(
        named("library-reading"),
        size,
        "light",
        "ready",
        async (p) => {
          await p.addInitScript(() => {
            addEventListener("DOMContentLoaded", () => {
              if (sessionStorage.getItem("settled")) return;
              const style = document.createElement("style");
              style.id = "unsettled";
              style.textContent = ".up-next h2 { margin-bottom: 37px !important; }";
              document.head.append(style);
            });
          });
        },
      );
      try {
        const drawn = () =>
          page.evaluate(() => {
            const box = (selector: string) => {
              const rect = document.querySelector(selector)?.getBoundingClientRect();
              return rect ? [rect.left, rect.top, rect.width, rect.height].map(Math.round) : null;
            };
            return {
              tabs: [...document.querySelectorAll(".view-tabs a")].map((a) => a.textContent),
              upNext: box(".up-next"),
              place: document.querySelector(".up-next")?.getAttribute("aria-hidden") === "true",
              cards: document.querySelectorAll(".up-next-list > li").length,
              firstCard: box(".up-next-list > li"),
              // Where the list starts: its first row, or the first bar standing in for one.
              list: box(".lib-rows > li")?.[1] ?? box(".loading .skeleton-row")?.[1] ?? -1,
              loading: !!document.querySelector(".loading"),
              links: document.querySelectorAll(".up-next a").length,
            };
          });
        await page.locator(".lib-rows > li").first().waitFor();
        const unsettled = await drawn();
        // It settles, and the room kept is the room it has when the page is left.
        await page.evaluate(async () => {
          await document.fonts.ready;
          sessionStorage.setItem("settled", "1");
          document.getElementById("unsettled")?.remove();
          await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        });
        const ready = await drawn();
        expect(unsettled.upNext?.[3], size).toBe((ready.upNext?.[3] ?? 0) + 37);
        expect(ready.tabs, size).toEqual(["Unread 9", "Read 1", "Archive 2", "All 15"]);
        expect(ready.place, size).toBe(false);
        expect(ready.cards, size).toBe(5);

        // An item is opened and left again, and this time the Library's data is on the way.
        await page.locator(".lib-rows a.item-title").first().click();
        await page.locator(".reader-bar").waitFor();
        await page.evaluate(() => localStorage.setItem("screens.hold", "1"));
        await page.goBack();
        await page.locator(".loading").waitFor();
        const again = await drawn();
        expect(again.loading, size).toBe(true);
        // The counts the review saw vanish are still on the tabs.
        expect(again.tabs, size).toEqual(ready.tabs);
        // Up next's place is bars and nothing else, in the room Up next had: so on one column the
        // list starts where it started (it was 150 pixels higher, and jumped), and beside the
        // list the rail does not come and go.
        expect(again.place, size).toBe(true);
        expect(again.links, size).toBe(0);
        expect(again.cards, size).toBe(ready.cards);
        expect(again.upNext, size).toEqual(ready.upNext);
        expect(
          Math.abs((again.firstCard?.[3] ?? 0) - (ready.firstCard?.[3] ?? 0)),
          size,
        ).toBeLessThan(3);
        expect(again.list, size).toBe(ready.list);
      } finally {
        await page.evaluate(() => localStorage.removeItem("screens.hold")).catch(() => {});
        await page.close();
      }
    }
  });

  it("keeps no place for Up next the first time, when nothing is known of it", async () => {
    const page = await harness.open(named("library-reading"), "phone", "light", "loading");
    try {
      await page.locator(".loading").waitFor();
      expect(await page.locator(".up-next").count()).toBe(0);
      expect(await page.locator(".view-tabs .count").count()).toBe(0);
    } finally {
      await page.close();
    }
  });

  it("says offline calmly, and offers Add on the shelf that says to add", async () => {
    for (const theme of THEMES) {
      const offline = await harness.open(named("library-reading"), "phone", theme, "offline");
      try {
        const notice = offline.locator(".failure");
        await notice.waitFor();
        // Nothing went wrong: a status, in a card's own quiet frame, not an alert in red.
        expect(await notice.locator('[role="status"]').count(), theme).toBe(1);
        expect(await offline.locator('[role="alert"]').count(), theme).toBe(0);
        const frame = parse(await notice.evaluate((el) => getComputedStyle(el).borderTopColor));
        expect(frame, theme).toEqual(await token(offline, "--hairline"));
        expect(frame, theme).not.toEqual(await token(offline, "--danger"));
        await expect(notice.getByRole("button", { name: "Try again" }).count()).resolves.toBe(1);
      } finally {
        await offline.close();
      }
      // A fault keeps its red.
      const failed = await harness.open(named("library-reading"), "phone", theme, "error");
      try {
        const notice = failed.locator(".failure");
        await notice.waitFor();
        expect(await notice.locator('[role="alert"]').count(), theme).toBe(1);
        expect(
          parse(await notice.evaluate((el) => getComputedStyle(el).borderTopColor)),
          theme,
        ).toEqual(await token(failed, "--danger"));
      } finally {
        await failed.close();
      }
    }
    for (const size of ["desktop", "phone"] as const) {
      const page = await harness.open(named("library-reading"), size, "light", "nothing-to-read");
      try {
        await page.getByRole("button", { name: "Add a link or a file" }).click();
        await page.getByRole("dialog", { name: "Add to your Library" }).waitFor();
      } finally {
        await page.close();
      }
      // A library that holds nothing welcomes its member instead (decision 848), and the
      // welcome's Add opens the same dialog.
      const welcome = await harness.open(named("library-reading"), size, "light", "empty");
      try {
        await welcome.locator(".first-ways").getByRole("button", { name: "Add" }).click();
        await welcome.getByRole("dialog", { name: "Add to your Library" }).waitFor();
      } finally {
        await welcome.close();
      }
    }
  });

  it("draws the drop overlay over the window, not in the page's column", async () => {
    for (const size of ["desktop", "tablet"] as const) {
      const page = await harness.open(named("library-reading"), size, "light", "ready");
      try {
        await page.locator(".lib-rows > li").first().waitFor();
        const data = await page.evaluateHandle(() => {
          const transfer = new DataTransfer();
          transfer.setData("text/uri-list", "https://example.com/an-article");
          transfer.setData("text/plain", "https://example.com/an-article");
          return transfer;
        });
        await page.dispatchEvent("body", "dragenter", { dataTransfer: data });
        const overlay = page.getByTestId("drop-overlay");
        await overlay.waitFor();
        const drawn = await overlay.evaluate((el) => {
          const rect = el.getBoundingClientRect();
          return {
            box: [rect.left, rect.top, rect.width, rect.height].map(Math.round),
            window: [window.innerWidth, window.innerHeight],
          };
        });
        // The review saw a band of 760 pixels in the middle of the page.
        const [width, height] = drawn.window as [number, number];
        expect(drawn.box, size).toEqual([12, 12, width - 24, height - 24]);
      } finally {
        await page.close();
      }
    }
  });
});

describe("a Collection reads like a page of the Library (#389)", () => {
  /** Each row's title and the line under it, as drawn. */
  const rows = (page: Page) =>
    page.evaluate(() =>
      [...document.querySelectorAll(".content .item-row")].map((row) => ({
        title: row.querySelector(".item-title")?.textContent ?? "",
        // The age counts from now, so two pages drawn a moment apart may differ in it.
        line: (row.querySelector(".meta")?.textContent ?? "").replace(/\s+/g, " ").trim(),
        dated: row.querySelector(".meta time") !== null,
      })),
    );

  it("says what each tile holds, on one line under its name", async () => {
    for (const size of ["desktop", "phone"] as const) {
      const page = await harness.open(named("collections"), size, "light", "ready");
      try {
        const tiles = await page.evaluate(() =>
          [...document.querySelectorAll(".tiles > li")].map((tile) => {
            const line = tile.querySelector(".meta") as HTMLElement;
            return {
              words: line.textContent ?? "",
              // One line of its own text, not a wrapped one.
              lines: Math.round(
                line.getBoundingClientRect().height /
                  Number.parseFloat(getComputedStyle(line).lineHeight),
              ),
            };
          }),
        );
        expect(
          tiles.map((tile) => tile.words),
          size,
        ).toEqual(["4 items", "2 items", "1 item · Not for publication"]);
        expect(
          tiles.map((tile) => tile.lines),
          size,
        ).toEqual([1, 1, 1]);
      } finally {
        await page.close();
      }
    }
  });

  it("titles its page with its name, and draws its rows as the Library draws them", async () => {
    for (const size of ["desktop", "phone"] as const) {
      const library = await harness.open(named("library-all"), size, "light", "ready");
      const collection = await harness.open(named("collection"), size, "light", "ready");
      try {
        // A title to read: no field on the page, and what it holds on the line under it.
        expect(await collection.locator(".content input, .content textarea").count(), size).toBe(0);
        expect(await collection.locator(".page-header h1").textContent(), size).toBe(
          "Agent design",
        );
        expect(await collection.locator(".page-header .lede").textContent(), size).toBe("4 items");
        const inLibrary = new Map((await rows(library)).map((row) => [row.title, row]));
        const inCollection = await rows(collection);
        expect(inCollection, size).toHaveLength(4);
        for (const row of inCollection) {
          expect(row.dated, `${row.title} on a ${size}`).toBe(true);
          expect(row.line, `${row.title} on a ${size}`).toBe(inLibrary.get(row.title)?.line);
        }
      } finally {
        await library.close();
        await collection.close();
      }
    }
  });

  it("keeps what a Collection has besides its items under More, with a tick while it is on", async () => {
    const page = await harness.open(named("collection-menu"), "phone", "light", "ready");
    try {
      const menu = page.locator(".menu-items");
      expect(await menu.locator("button").allTextContents()).toEqual([
        "Rename…",
        "Not for publication",
        "Remove Collection",
      ]);
      const kept = menu.getByRole("button", { name: "Not for publication" });
      expect(await kept.getAttribute("aria-pressed")).toBe("true");
      // The tick is drawn at the row's end, and the row's words do not wrap for it.
      const drawn = await kept.evaluate((button) => {
        const tick = button.querySelector("svg") as SVGElement;
        return {
          tick: tick.getBoundingClientRect().right,
          row: button.getBoundingClientRect().right,
          height: button.getBoundingClientRect().height,
        };
      });
      expect(drawn.row - drawn.tick).toBeLessThanOrEqual(16);
      expect(drawn.height).toBeLessThanOrEqual(48);
      expect(await page.getByTestId("not-for-publication").textContent()).toBe(
        "Not for publication: the Publicist never uses these items",
      );
    } finally {
      await page.close();
    }
  });
});

describe("the Library's small things (#391)", () => {
  it("opens More as a sheet from the tab bar, with only what the bars lack", async ({ expect }) => {
    const page = await harness.open(named("library-reading"), "phone", "light", "ready");
    try {
      // By its class: away, the sheet is hidden, and has no role to be found by.
      const sheet = page.locator("nav.sidebar");
      const box = () =>
        sheet.evaluate((el) => {
          const at = el.getBoundingClientRect();
          return {
            top: Math.round(at.top),
            bottom: Math.round(at.bottom),
            left: Math.round(at.left),
            right: Math.round(at.right),
            window: { width: innerWidth, height: innerHeight },
          };
        });
      // Away, it waits under the screen: the review found it sliding in from the left, across
      // the screen from More.
      const away = await box();
      expect(away.top).toBeGreaterThanOrEqual(away.window.height);
      await page.getByRole("button", { name: "More", exact: true }).click();
      await expect.poll(async () => (await box()).bottom).toBe(away.window.height);
      const open = await box();
      expect([open.left, open.right]).toEqual([0, open.window.width]);
      // As tall as what it holds: most of the page stays in sight behind it.
      expect(open.top).toBeGreaterThan(open.window.height * 0.4);
      const shown = await sheet.evaluate((el) =>
        [...el.querySelectorAll("a, button")]
          .filter((control) => (control as HTMLElement).offsetParent !== null)
          .map((control) => control.getAttribute("aria-label") ?? control.textContent?.trim()),
      );
      // The tab bar has the four sections, and the top bar Add and Search: none of them twice.
      expect(shown).toEqual([
        "Close menu",
        "Collections",
        "Agent design",
        "Talk: calm software",
        "Home renovation",
        "Writing desk",
        "DDavid",
      ]);
      // A press beside it closes it, as it does every sheet.
      await page.mouse.click(open.window.width / 2, 120);
      await expect.poll(async () => (await box()).top).toBeGreaterThanOrEqual(open.window.height);
    } finally {
      await page.close();
    }
  });

  it("keeps the All view's filters on one row on a phone, and draws no bar that says nothing", async () => {
    const page = await harness.open(named("library-all"), "phone", "light", "ready");
    try {
      const filters = page.locator(".all-filters");
      await filters.waitFor();
      const row = await filters.evaluate((el) => ({
        tops: [
          ...new Set(
            [...el.querySelectorAll("select")].map((f) =>
              Math.round(f.getBoundingClientRect().top),
            ),
          ),
        ].length,
        fields: el.querySelectorAll("select").length,
        scrolls: el.scrollWidth > el.clientWidth,
        height: Math.round(el.getBoundingClientRect().height),
        tooWide: document.documentElement.scrollWidth - innerWidth,
      }));
      // The review found them in two rows over the list.
      expect(row.fields).toBe(3);
      expect(row.tops).toBe(1);
      expect(row.scrolls).toBe(true);
      expect(row.height).toBeLessThanOrEqual(60);
      expect(row.tooWide).toBeLessThanOrEqual(0);
      // A bar is drawn where something was read: never an empty one, and none on a row that is
      // Done or kept as Reference (decision 820).
      const bars = await page.getByRole("list", { name: "Saved items" }).evaluate((list) =>
        [...list.querySelectorAll(".item-row")].map((item) => ({
          shelf: item.querySelector('[data-testid="shelf"]')?.textContent ?? "",
          bar: item.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow") ?? null,
        })),
      );
      expect(bars.length).toBeGreaterThan(8);
      expect(bars.filter((row) => row.bar !== null && Number(row.bar) < 10)).toEqual([]);
      expect(
        bars.filter((row) => row.bar !== null && /\bRead\b|Reference/.test(row.shelf)),
      ).toEqual([]);
      expect(bars.some((row) => row.bar !== null)).toBe(true);
    } finally {
      await page.close();
    }
  });
});

describe("Back from an item returns to the row that was opened (#870)", () => {
  for (const size of ["desktop", "phone"] as const)
    it(`with the browser's Back and with the reader's own, on a ${size}`, async ({ expect }) => {
      const page = await harness.open(named("library-reading"), size, "light", "ready");
      try {
        await page.evaluate(() => localStorage.setItem("screens.library", "long"));
        await page.reload();
        const rows = page.getByRole("list", { name: "Saved items" }).getByRole("listitem");
        await expect.poll(() => rows.count(), { timeout: 10_000 }).toBe(50);
        for (const shown of [100, 150]) {
          await page.getByRole("button", { name: /^Show \d+ more/ }).click();
          await expect.poll(() => rows.count(), { timeout: 10_000 }).toBe(shown);
        }
        const row = page.getByRole("link", { name: "Saved page 120", exact: true });
        await row.evaluate((el) => el.scrollIntoView({ block: "center" }));
        const top = () => row.evaluate((el) => Math.round(el.getBoundingClientRect().top));
        const was = await top();
        for (const back of ["browser", "reader"]) {
          await row.click();
          await page.waitForURL("**/items/long-120");
          const out = page.getByRole("link", { name: "Back to the Library" });
          await out.waitFor();
          if (back === "browser") await page.goBack();
          else await out.click();
          await page.waitForURL((url) => url.pathname === "/");
          await expect.poll(() => rows.count(), { timeout: 10_000 }).toBe(150);
          expect(Math.abs((await top()) - was), `${back}'s Back`).toBeLessThanOrEqual(4);
        }
        // Away from the list the reader's Back is the link it was: nothing is stepped back to.
        await page.goto(new URL("/items/long-120", page.url()).href);
        await page.getByRole("link", { name: "Back to the Library" }).click();
        await page.waitForURL((url) => url.pathname === "/");
        await expect.poll(() => rows.count(), { timeout: 10_000 }).toBe(50);
      } finally {
        await page.close();
      }
    });
});
