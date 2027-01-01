// @vitest-environment node
/** What the design reviews measured of the Writing desk and Search (see `kit.ts`), kept from slipping back. */
import { describe, expect, it } from "vitest";
import { designHarness, named } from "./kit.ts";

const harness = designHarness(5224);

describe("the Writing desk and Search say a thing once (#389)", () => {
  it("heads a pitch with its few words, and names each item under it once", async () => {
    for (const size of ["desktop", "phone"] as const) {
      const page = await harness.open(named("desk"), size, "light", "ready");
      try {
        const pitch = await page.evaluate(() => {
          const card = document.querySelector(".pitch") as HTMLElement;
          const heading = card.querySelector("h3") as HTMLElement;
          const angle = card.querySelector(".pitch-angle") as HTMLElement;
          const support = card.querySelector(".pitch-support") as HTMLElement;
          const left = (el: Element | null) =>
            Math.round((el as Element).getBoundingClientRect().left);
          return {
            heading: heading.textContent,
            headingLines: Math.round(
              heading.getBoundingClientRect().height /
                Number.parseFloat(getComputedStyle(heading).lineHeight),
            ),
            angle: { tag: angle.tagName, weight: Number(getComputedStyle(angle).fontWeight) },
            titles: [...support.querySelectorAll("a")].map((a) => a.textContent),
            passages: support.querySelectorAll("q").length,
            edges: [left(support.querySelector("strong")), left(support.querySelector("a"))],
          };
        });
        // The review read a heading of six bold lines: the angle. The heading is the few words
        // the Publicist gives the pitch, and the angle is text under it.
        expect(pitch.heading, size).toBe("AI agents");
        expect(pitch.headingLines, size).toBe(1);
        expect(pitch.angle, size).toEqual({ tag: "P", weight: 400 });
        // Two passages of one item stand under its one name.
        expect(pitch.titles, size).toEqual([
          "The bitter lesson, revisited",
          "Thread: why every agent needs an undo button",
        ]);
        expect(pitch.passages, size).toBe(2);
        // The sources start where their heading starts.
        expect(pitch.edges[1], size).toBe(pitch.edges[0]);
      } finally {
        await page.close();
      }
    }
  });

  it("shows a draft's sources as numbers, in its text and beside it, and keeps the caret", async ({
    expect,
  }) => {
    const page = await harness.open(named("draft"), "desktop", "light", "ready");
    try {
      const editor = page.getByRole("textbox", { name: "Draft" });
      const text = await editor.inputValue();
      // No mark as it is stored, in the text or in the list: each is its source's number.
      expect(text).not.toMatch(/\[(highlight|note|item):/);
      expect(text.match(/\[source\u00a0\d+\]/g)).toEqual([
        "[source\u00a01]",
        "[source\u00a02]",
        "[source\u00a03]",
      ]);
      const sources = page.getByRole("region", { name: "Sources" });
      expect(await sources.locator(".source-numbers").allTextContents()).toEqual([
        "Source 1",
        "Source 2",
        "Source 3",
      ]);
      expect(await sources.textContent()).not.toMatch(/\[(highlight|note|item):/);
      // A number typed in the middle of the text becomes the field's own spelling of it, and the
      // caret stays behind what was typed: a field given new text would send it to the end.
      await editor.evaluate((field: HTMLTextAreaElement) => {
        const at = field.value.indexOf("Most reading");
        field.focus();
        field.setSelectionRange(at, at);
      });
      await editor.pressSequentially("[source 1] ");
      const typed = await editor.evaluate((field: HTMLTextAreaElement) => ({
        value: field.value,
        caret: field.selectionStart,
      }));
      const at = typed.value.indexOf("[source\u00a01] Most reading");
      expect(at).toBeGreaterThan(0);
      expect(typed.caret).toBe(at + "[source 1] ".length);
      // The draft saves itself, and its page says so where it is in sight (#934): at its top, in
      // the bar that stays there. The save leaves the text and the caret as they were.
      const mark = page.locator(".reader-bar .save-mark");
      await expect.poll(() => mark.textContent(), { timeout: 5000 }).toBe("Saved");
      expect(await mark.isVisible()).toBe(true);
      expect(
        await editor.evaluate((field: HTMLTextAreaElement) => [field.value, field.selectionStart]),
      ).toEqual([typed.value, typed.caret]);
    } finally {
      await page.close();
    }
  });

  it("scrolls the page alone for a long draft, and keeps what is written in sight (#938)", async ({
    expect,
  }) => {
    for (const size of ["phone", "desktop"] as const) {
      const page = await harness.open(named("draft"), size, "light", "ready");
      try {
        const editor = page.getByRole("textbox", { name: "Draft" });
        await editor.fill("A paragraph of an article that somebody writes here.\n\n".repeat(60));
        const grown = await editor.evaluate((field: HTMLTextAreaElement) => ({
          inside: field.scrollHeight - field.clientHeight,
          taller: field.offsetHeight > window.innerHeight,
        }));
        expect(grown, size).toEqual({ inside: 0, taller: true });
        // Writing on at its end, from where that end is at the window's foot.
        await editor.press("End");
        await editor.evaluate((field: HTMLTextAreaElement) => {
          window.scrollBy(0, field.getBoundingClientRect().bottom - window.innerHeight);
        });
        for (let i = 0; i < 4; i++) await editor.press("Enter");
        const under = await editor.evaluate(
          (field: HTMLTextAreaElement) => field.getBoundingClientRect().bottom - window.innerHeight,
        );
        expect(under, size).toBeLessThanOrEqual(1);
        // Writing in the middle of the text moves the page nowhere.
        const before = await editor.evaluate((field: HTMLTextAreaElement) => {
          field.setSelectionRange(400, 400);
          window.scrollTo(0, 300);
          return window.scrollY;
        });
        await page.evaluate(() => document.execCommand("insertText", false, "x"));
        expect(await page.evaluate(() => window.scrollY), size).toBe(before);
      } finally {
        await page.close();
      }
    }
  });

  it("goes on with a draft of its own when it was changed elsewhere, on the same page (#934)", async ({
    expect,
  }) => {
    const page = await harness.open(named("draft-elsewhere"), "desktop", "light", "ready");
    try {
      // The address moved; the field, its words and what is typed next did not.
      const editor = page.getByRole("textbox", { name: "Draft" });
      expect(await editor.inputValue()).toContain("I have not turned one on since.");
      // The other draft is another page, read afresh.
      await page.getByRole("link", { name: "Open the other one" }).click();
      await page.waitForURL("**/desk/drafts/dr1");
      await expect.poll(() => editor.inputValue()).toBe("Written on the phone.");
    } finally {
      await page.close();
    }
  });

  it("puts Search's kinds and filters on one row on a phone, over results on hairlines", async () => {
    const page = await harness.open(named("search"), "phone", "light", "ready");
    try {
      const drawn = await page.evaluate(() => {
        const filters = document.querySelector(".search-filters") as HTMLElement;
        const first = document.querySelector(".result-row") as HTMLElement;
        const probe = document.createElement("div");
        probe.style.color = "var(--hairline)";
        document.body.append(probe);
        const hairline = getComputedStyle(probe).color;
        probe.remove();
        return {
          middles: [...filters.querySelectorAll("button, select")].map((control) => {
            const box = control.getBoundingClientRect();
            return Math.round(box.top + box.height / 2);
          }),
          first: first.getBoundingClientRect().top,
          scrolls: filters.scrollWidth > filters.clientWidth,
          edges: [filters.getBoundingClientRect().left, filters.getBoundingClientRect().right],
          width: window.innerWidth,
          lines: [getComputedStyle(first).borderBottomColor, hairline],
        };
      });
      // Five kinds and three filters, all on one line.
      expect(drawn.middles).toHaveLength(8);
      expect(Math.max(...drawn.middles) - Math.min(...drawn.middles)).toBeLessThanOrEqual(1);
      // The review measured the first result at 395 pixels, under five rows of controls.
      expect(drawn.first).toBeLessThan(280);
      // The row scrolls sideways and runs to the screen's edges, so what is cut off shows.
      expect(drawn.scrolls).toBe(true);
      expect(drawn.edges).toEqual([0, drawn.width]);
      expect(drawn.lines[0]).toBe(drawn.lines[1]);
      // The last filter is reached by scrolling the row, not the page.
      const collection = page.getByRole("combobox", { name: "Collection" });
      await collection.scrollIntoViewIfNeeded();
      const box = await collection.boundingBox();
      expect(box && box.x >= 0 && box.x + box.width <= drawn.width).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(drawn.width);
    } finally {
      await page.close();
    }
  });

  it("hands the words that were searched for to Chat, for the owner to send", async ({
    expect,
  }) => {
    const page = await harness.open(named("search"), "desktop", "light", "ready");
    try {
      const ask = page.getByRole("link", { name: "Ask the Librarian in Chat" });
      expect(await ask.getAttribute("href")).toBe("/chat?ask=agent%20undo");
      await ask.click();
      const field = page.getByRole("textbox", { name: "Message the Librarian" });
      await field.waitFor();
      await expect.poll(() => field.inputValue()).toBe("agent undo");
      // The field is ready to go on in, nothing was sent, and the address let go of the words.
      expect(await field.evaluate((el) => el === document.activeElement)).toBe(true);
      await expect.poll(() => new URL(page.url()).search).toBe("");
      expect(new URL(page.url()).pathname).toBe("/chat");
      expect(await page.getByRole("button", { name: "Send" }).isEnabled()).toBe(true);
    } finally {
      await page.close();
    }
  });
});
