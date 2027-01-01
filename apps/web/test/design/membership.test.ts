// @vitest-environment node
/** What the design reviews measured of Membership, the account pages and the signed-out card (see `kit.ts`), kept from slipping back. */
import { describe, expect, it } from "vitest";
import { designHarness, named, parse, token } from "./kit.ts";

const harness = designHarness(5227);

describe("Membership saves by itself, a part at a time, and shows the strongest interests (#368)", () => {
  it("has no Save button: a changed field says Saved after its own words, and nothing moves", async () => {
    // Every field of the two parts that save by themselves, at the widest column and the
    // narrowest. (There were three until the member's budget went, decision 840.)
    const forms: [screen: string, fields: number][] = [
      ["membership-librarian", 7],
      ["membership-publicist", 3],
    ];
    for (const [size, [screen, expected]] of (["desktop", "phone"] as const).flatMap((size) =>
      forms.map((form) => [size, form] as const),
    )) {
      const page = await harness.open(named(screen), size, "light", "ready");
      try {
        expect(await page.getByRole("button", { name: "Save", exact: true }).count(), size).toBe(0);
        // The form's own height: what follows it on the page loads by itself.
        const tall = () =>
          page.evaluate(
            () =>
              (document.querySelector("form.settings") as Element).getBoundingClientRect().height,
          );
        const before = await tall();
        const fields = page.locator("form.settings .field");
        const count = await fields.count();
        expect(count, `${size}, ${screen}`).toBe(expected);
        for (let n = 0; n < count; n++) {
          const field = fields.nth(n);
          const said = field.locator("label span, .field-words").first();
          const name = `${size}: ${((await said.textContent()) ?? "").trim()}`;
          const kind = await field.evaluate((el) => {
            const control = el.querySelector("select, textarea, input") as HTMLInputElement;
            return control.tagName === "INPUT" ? control.type : control.tagName.toLowerCase();
          });
          const control = field.locator("select, textarea, input").first();
          // A choice is saved as it is made; words and numbers when their field is left.
          if (kind === "select") await control.selectOption({ index: 0 });
          else if (kind === "checkbox") await control.click();
          else {
            await control.fill(kind === "number" ? "2" : "Short answers.");
            await control.blur();
          }
          const mark = field.locator(".save-mark", { hasText: "Saved" });
          await mark.waitFor();
          // One mark on the page, where the change was made, and the form as tall as it was.
          expect(await page.locator(".save-mark").count(), name).toBe(1);
          expect(await tall(), name).toBe(before);
          // The mark is on the line of the field's own words, inside the field.
          const placed = await field.evaluate((el) => {
            const box = el.getBoundingClientRect();
            const drawn = (el.querySelector(".save-mark") as Element).getBoundingClientRect();
            const words = (
              el.querySelector("label span, .field-words") as Element
            ).getBoundingClientRect();
            return {
              inside: drawn.left >= box.left && drawn.right <= box.right + 0.5,
              onLine: drawn.top >= words.top - 1 && drawn.bottom <= words.top + 26,
            };
          });
          expect(placed, name).toEqual({ inside: true, onLine: true });
        }
        expect(await page.getByRole("status").filter({ hasText: "Saved" }).count(), size).toBe(1);
      } finally {
        await page.close();
      }
    }
  });

  it("lists ten of 63 interests until asked for all, each with a bar of five steps", async () => {
    const page = await harness.open(named("membership-memories"), "phone", "light", "ready");
    try {
      const section = page.locator("#interest-profile-section");
      const rows = section.locator(".interest-row");
      await rows.first().waitFor();
      expect(await rows.count()).toBe(10);
      // The review measured 3,823 pixels for the 63 rows.
      expect((await section.boundingBox())?.height).toBeLessThan(1500);
      const bars = await section.evaluate((el) =>
        [...el.querySelectorAll(".interest-bar")].map((bar) => ({
          steps: bar.children.length,
          on: bar.querySelectorAll(".on").length,
          says: bar.getAttribute("aria-label"),
        })),
      );
      expect(bars.every((bar) => bar.steps === 5)).toBe(true);
      // The strongest line is one the owner wants less of, then one they want more of.
      expect(bars.slice(0, 2)).toEqual([
        { steps: 5, on: 1, says: "Much less of this" },
        { steps: 5, on: 5, says: "Much more of this" },
      ]);
      expect(await section.getByText(/[+-]\d\.\d\d/).count()).toBe(0);
      // The owner's choice shows as chosen, in the ink.
      const chosen = rows.first().getByRole("button", { name: /^Less of this/ });
      expect(await chosen.getAttribute("aria-pressed")).toBe("true");
      await page.getByRole("button", { name: "Show all 63" }).click();
      expect(await rows.count()).toBe(63);
      await page.getByRole("button", { name: "Show the 10 strongest" }).click();
      expect(await rows.count()).toBe(10);
    } finally {
      await page.close();
    }
  });

  it("keeps the list of parts beside the part on a wide window, and starts each part at its top", async ({
    expect,
  }) => {
    const page = await harness.open(named("membership-memories"), "desktop", "light", "ready");
    try {
      const contents = page.getByRole("navigation", { name: "Membership sections" });
      const current = contents.locator('[aria-current="page"]');
      expect(await current.textContent()).toBe("About you");
      // The part that is shown is marked as the open source is in Feeds: tinted, with a line.
      const drawn = await current.evaluate((link) => {
        const style = getComputedStyle(link);
        return { fill: style.backgroundColor, line: style.boxShadow };
      });
      expect(parse(drawn.fill)).toEqual(await token(page, "--tint"));
      expect(drawn.line).toContain("inset");
      // The page keeps its name, and the part starts level with the list.
      expect(await page.locator(".page-header h1").textContent()).toBe("Membership");
      const tops = await page.evaluate(() => ({
        list: (document.querySelector(".settings-contents a") as Element).getBoundingClientRect()
          .top,
        part: (document.querySelector(".settings-part h2") as Element).getBoundingClientRect().top,
      }));
      expect(Math.abs(tops.part - tops.list)).toBeLessThan(12);
      // Far down a part, another is opened: it is read from its top, and the address names it.
      await page.locator("#interest-profile-section").scrollIntoViewIfNeeded();
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(200);
      await contents.getByRole("link", { name: "The Librarian", exact: true }).click();
      await page.getByLabel("Notes to the Librarian").waitFor();
      expect(new URL(page.url()).search).toBe("?section=librarian");
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
      expect(await contents.locator('[aria-current="page"]').textContent()).toBe("The Librarian");
      expect(await page.title()).toBe("The Librarian · Membership · Ink & Wit");
      // Words typed in a part are kept while another is looked at, and Back returns to it.
      await page.getByLabel("Notes to the Librarian").fill("Short answers.");
      await contents.getByRole("link", { name: "The Librarian's runs" }).click();
      await page.locator("#librarian-runs-section").waitFor();
      await page.goBack();
      await expect
        .poll(() => page.getByRole("textbox", { name: "Notes to the Librarian" }).inputValue())
        .toBe("Short answers.");
      expect(new URL(page.url()).search).toBe("?section=librarian");
    } finally {
      await page.close();
    }
  });

  it("lists the parts under the card on a phone and an upright tablet, each a page with a way back", async () => {
    for (const size of ["phone", "tablet"] as const) {
      const page = await harness.open(named("membership"), size, "light", "ready");
      try {
        const contents = page.getByRole("navigation", { name: "Membership sections" });
        const rows = contents.getByRole("link");
        await rows.first().waitFor();
        expect(await rows.locator("strong").allTextContents(), size).toEqual([
          "The Librarian",
          "About you",
          "The Publicist",
          "The Librarian's runs",
          "Invitations",
          "Extension and assistants",
          "Your data",
          "Account",
          "This device",
        ]);
        // The card first, then the list, and the whole of it in two screens at most.
        const card = await page.locator(".mc-section").boundingBox();
        const list = await contents.boundingBox();
        if (!card || !list) throw new Error("the card or the list is not drawn");
        expect(list.y, size).toBeGreaterThanOrEqual(card.y + card.height);
        const screen = page.viewportSize();
        expect(await page.evaluate(() => document.documentElement.scrollHeight), size).toBeLessThan(
          2 * (screen?.height ?? 0),
        );
        // Each row says what is in its part, in a line that is read, not cut.
        const lines = await rows.locator("small").evaluateAll((all) =>
          all.map((line) => ({
            said: (line.textContent ?? "").length,
            cut: line.scrollWidth > line.clientWidth + 1,
          })),
        );
        expect(
          lines.every((line) => line.said > 20 && !line.cut),
          size,
        ).toBe(true);
        await rows.filter({ hasText: "Account" }).click();
        await page.getByRole("heading", { level: 1, name: "Account" }).waitFor();
        expect(new URL(page.url()).search, size).toBe("?section=account");
        expect(await page.evaluate(() => window.scrollY), size).toBe(0);
        // The part's name is the title; no list of parts, and the round arrow leads back.
        expect(await contents.count(), size).toBe(0);
        const back = page.getByRole("link", { name: "Back to Membership" });
        const title = await page.locator(".page-header h1").boundingBox();
        const arrow = await back.boundingBox();
        if (!title || !arrow) throw new Error("the title or the way back is not drawn");
        expect(arrow.y + arrow.height, size).toBeLessThanOrEqual(title.y);
        await back.click();
        await rows.first().waitFor();
        expect(new URL(page.url()).search, size).toBe("");
      } finally {
        await page.close();
      }
    }
  });

  it("does not draw a part's name twice where it is the page's title", async () => {
    // On a phone "The Librarian" is the title of its page, so its section's heading is not drawn;
    // beside the list of parts it is the heading that says which part this is.
    for (const [size, shown] of [
      ["phone", false],
      ["desktop", true],
    ] as const) {
      for (const [screen, name, tag] of [
        ["membership-librarian", "The Librarian", "legend"],
        ["membership-invitations", "Invitations", "h2"],
        ["membership-device", "This device", "h2"],
      ] as const) {
        const page = await harness.open(named(screen), size, "light", "ready");
        try {
          const heading = page.locator(`.settings-part ${tag}`, { hasText: name }).first();
          await heading.waitFor({ state: "attached" });
          const box = await heading.boundingBox();
          expect((box?.width ?? 0) > 1 && (box?.height ?? 0) > 1, `${size}, ${screen}`).toBe(shown);
          // A second section of the part keeps its heading.
          if (screen === "membership-device")
            expect(
              (await page.locator(".settings-part legend", { hasText: "Appearance" }).boundingBox())
                ?.height,
              size,
            ).toBeGreaterThan(10);
        } finally {
          await page.close();
        }
      }
    }
  });
});

describe("the account pages read as one hand (#390)", () => {
  it("sets Membership's explanations at 13 pixels, regular, and its fields in one face", async () => {
    for (const name of [
      "membership-librarian",
      "membership-publicist",
      "membership-device",
      "membership-memories",
      "membership-runs",
    ]) {
      const page = await harness.open(named(name), "desktop", "light", "ready");
      try {
        const drawn = await page.evaluate(() => {
          const said = [
            ...document.querySelectorAll<HTMLElement>(
              ".settings-page p > small, .settings-page label small",
            ),
          ].filter((el) => el.checkVisibility() && (el.textContent ?? "").trim());
          const fields = [
            ...document.querySelectorAll<HTMLElement>(
              ".settings-page :is(input:not([type=checkbox], [type=radio]), select, textarea)",
            ),
          ].filter((el) => el.checkVisibility());
          return {
            hints: [
              ...new Set(
                said.map(
                  (el) => `${getComputedStyle(el).fontSize} ${getComputedStyle(el).fontWeight}`,
                ),
              ),
            ],
            count: said.length,
            faces: [...new Set(fields.map((el) => getComputedStyle(el).fontFamily))],
            body: getComputedStyle(document.querySelector(".settings-page") as Element).fontFamily,
            // What a part is for, under its name: the page's own size on every part (#469).
            intros: [...document.querySelectorAll(".settings-page :is(section, fieldset)")]
              .map((part) => part.querySelector<HTMLElement>(":scope > p.muted"))
              .filter((el) => el?.checkVisibility())
              .map((el) => getComputedStyle(el as HTMLElement).fontSize),
            page: getComputedStyle(document.querySelector(".settings-page") as Element).fontSize,
          };
        });
        // The review read 12 pixels in a heavier weight: fine print beside the fields it explains.
        // A part with no fine print has none to measure; This device has some under each choice.
        if (name === "membership-device") expect(drawn.count, name).toBeGreaterThan(0);
        if (drawn.count) expect(drawn.hints, name).toEqual(["13px 400"]);
        // The pass found the parts' first lines in two sizes: fine print on four parts, the
        // page's size on three.
        expect(drawn.intros.length, name).toBeGreaterThan(0);
        expect([...new Set(drawn.intros)], name).toEqual([drawn.page]);
        // A text area stood in the reading face beside fields in the display face.
        if (drawn.faces.length) expect(drawn.faces, name).toEqual([drawn.body]);
      } finally {
        await page.close();
      }
    }
  });

  it("draws a device that gets notifications as a row, its buttons clear of its words", async () => {
    for (const size of ["desktop", "phone"] as const) {
      const page = await harness.open(named("membership-device"), size, "light", "ready");
      try {
        const rows = await page.evaluate(() =>
          [...document.querySelectorAll(".push-devices > li")].map((row) => {
            const words = (row.querySelector(".item-row") as HTMLElement).getBoundingClientRect();
            const title = row.querySelector(".item-title") as HTMLElement;
            const buttons = [...row.querySelectorAll("button")].map((b) =>
              b.getBoundingClientRect(),
            );
            const range = document.createRange();
            range.selectNodeContents(row.querySelector(".meta") as HTMLElement);
            const meta = range.getBoundingClientRect();
            return {
              titleLines: Math.round(
                title.getBoundingClientRect().height /
                  Number.parseFloat(getComputedStyle(title).lineHeight),
              ),
              // The words end before the first button begins, or stand over it.
              clear: buttons.every(
                (b) =>
                  b.left >= Math.max(meta.right, title.getBoundingClientRect().right) ||
                  b.top >= words.bottom,
              ),
              under: buttons.every((b) => b.top >= words.bottom),
              names: [...row.querySelectorAll("button")].map((b) => b.textContent),
            };
          }),
        );
        expect(rows, size).toHaveLength(2);
        for (const row of rows) {
          expect(row.names, size).toEqual(["Send a test", "Remove"]);
          expect(row.titleLines, size).toBe(1);
          // The review's picture: "last notified Dec 1" ran under the first button.
          expect(row.clear, size).toBe(true);
          expect(row.under, size).toBe(size === "phone");
        }
      } finally {
        await page.close();
      }
    }
  });

  it("lists the keyboard's shortcuts where there is something to point with, and not on a phone", async () => {
    for (const [size, listed] of [
      ["desktop", true],
      ["phone", false],
      ["tablet", false],
    ] as const) {
      const page = await harness.open(named("membership-device"), size, "light", "ready");
      try {
        await page.getByRole("group", { name: "Reading" }).waitFor();
        expect(await page.getByRole("heading", { name: "Keyboard shortcuts" }).count(), size).toBe(
          listed ? 1 : 0,
        );
        if (size !== "phone") continue;
        // A choice's name stands over its values, which share one line.
        const choices = await page.evaluate(() =>
          [...document.querySelectorAll(".choice-row")].map((row) => {
            const tops = [...row.querySelectorAll("label")].map((label) =>
              Math.round(label.getBoundingClientRect().top),
            );
            const name = (
              row.querySelector(".choice-label") as HTMLElement
            ).getBoundingClientRect();
            return { lines: new Set(tops).size, over: tops.every((top) => top >= name.bottom - 1) };
          }),
        );
        expect(choices).toEqual([
          { lines: 1, over: true },
          { lines: 1, over: true },
        ]);
      } finally {
        await page.close();
      }
    }
    // The list of parts does not promise them either.
    const parts = await harness.open(named("membership"), "phone", "light", "ready");
    try {
      const about = parts.locator(".settings-parts a", { hasText: "This device" }).locator("small");
      expect(await about.textContent()).toBe(
        "Notifications, offline copies, appearance and reading.",
      );
    } finally {
      await parts.close();
    }
  });

  it("gives a deleted item's title the row's width on a phone, with its buttons under it", async () => {
    const page = await harness.open(named("deleted"), "phone", "light", "ready");
    try {
      const rows = await page.evaluate(() =>
        [...document.querySelectorAll('[aria-label="Deleted items"] > li')].map((row) => {
          const title = row.querySelector(".item-title") as HTMLElement;
          const box = title.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(title);
          return {
            // The review: about 100 pixels beside the buttons, and three lines.
            room: Math.round(
              (row.querySelector(".item-row") as HTMLElement).getBoundingClientRect().width,
            ),
            lines: Math.round(box.height / Number.parseFloat(getComputedStyle(title).lineHeight)),
            words: Math.round(range.getBoundingClientRect().width),
            under: [...row.querySelectorAll("button")].every(
              (b) => b.getBoundingClientRect().top >= box.bottom,
            ),
            bars: row.querySelectorAll('[role="progressbar"]').length,
          };
        }),
      );
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        expect(row.room).toBeGreaterThanOrEqual(340);
        // A title that fits the row is one line.
        if (row.words < row.room) expect(row.lines).toBe(1);
        expect(row.under).toBe(true);
        expect(row.bars).toBe(0);
      }
    } finally {
      await page.close();
    }
  });
});

describe("Membership, the account and the signed-out card, screen by screen (#469)", () => {
  it("draws a choice among a few as joined values, a figure as wide as its words, and buttons of one height", async () => {
    // A choice on This device: its values touch, share a line, and the chosen one is filled.
    for (const size of ["desktop", "phone"] as const) {
      const page = await harness.open(named("membership-device"), size, "light", "ready");
      try {
        const groups = await page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>(".segments")].map((group) => {
            const values = [...group.querySelectorAll("label")].map((label) => {
              const box = label.getBoundingClientRect();
              return {
                left: Math.round(box.left),
                right: Math.round(box.right),
                top: Math.round(box.top),
                height: Math.round(box.height),
                chosen: label.querySelector("input")?.checked ?? false,
                fill: getComputedStyle(label).backgroundColor,
                // The radio button itself is not drawn, and covers its value.
                button: getComputedStyle(label.querySelector("input") as Element).opacity,
              };
            });
            return values;
          }),
        );
        expect(groups.length, size).toBe(3);
        for (const values of groups) {
          expect(new Set(values.map((value) => value.top)).size, size).toBe(1);
          expect(new Set(values.map((value) => value.height)).size, size).toBe(1);
          for (let i = 1; i < values.length; i++)
            expect(values[i]?.left, size).toBe(values[i - 1]?.right);
          const chosen = values.filter((value) => value.chosen);
          expect(chosen.length, size).toBe(1);
          for (const value of values) {
            expect(value.button, size).toBe("0");
            if (!value.chosen) expect(value.fill, size).not.toBe(chosen[0]?.fill);
          }
          if (size === "phone") expect(values[0]?.height).toBeGreaterThanOrEqual(44);
        }
      } finally {
        await page.close();
      }
    }

    // The runs' figures: the review's pass found a caption in four short lines under its number.
    const runs = await harness.open(named("membership-runs"), "desktop", "light", "ready");
    try {
      const captions = await runs.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".run-figures dt")].map((dt) => ({
          words: (dt.textContent ?? "").trim(),
          lines: Math.round(
            dt.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(dt).lineHeight),
          ),
        })),
      );
      expect(captions.length).toBe(2);
      for (const caption of captions) expect(caption.lines, caption.words).toBe(1);
    } finally {
      await runs.close();
    }

    // The two buttons that add a way to sign in: one height, on one line, clear of each other.
    for (const size of ["desktop", "phone"] as const) {
      const ways = await harness.open(named("membership-ways"), size, "light", "empty");
      try {
        const buttons = await ways.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>("p.passkey-add button")].map((button) => {
            const box = button.getBoundingClientRect();
            return {
              top: Math.round(box.top),
              bottom: Math.round(box.bottom),
              left: Math.round(box.left),
              right: Math.round(box.right),
            };
          }),
        );
        expect(buttons.length, size).toBe(2);
        expect(buttons[1]?.top, size).toBe(buttons[0]?.top);
        expect(buttons[1]?.bottom, size).toBe(buttons[0]?.bottom);
        expect((buttons[1]?.left ?? 0) - (buttons[0]?.right ?? 0), size).toBeGreaterThanOrEqual(8);
      } finally {
        await ways.close();
      }
    }
  });

  it("names a confirm page inside the shell, and keeps the card's small line whole on a phone", async () => {
    for (const [name, title] of [
      ["confirm", "Confirm it is you"],
      ["confirm-email", "Confirm your e-mail address"],
    ] as const) {
      const page = await harness.open(named(name), "desktop", "light", "ready");
      try {
        const drawn = await page.evaluate(() => {
          const heading = document.querySelector<HTMLElement>("#content h1");
          const button = document.querySelector<HTMLElement>("#content .sign-in button.large");
          return {
            title: heading?.textContent,
            lines: heading
              ? Math.round(
                  heading.getBoundingClientRect().height /
                    Number.parseFloat(getComputedStyle(heading).lineHeight),
                )
              : 0,
            button: Math.round(button?.getBoundingClientRect().width ?? 0),
          };
        });
        expect(drawn.title, name).toBe(title);
        expect(drawn.lines, name).toBe(1);
        // The review's pass found a button 740 pixels wide under one line of words.
        expect(drawn.button, name).toBeGreaterThan(200);
        expect(drawn.button, name).toBeLessThanOrEqual(448);
      } finally {
        await page.close();
      }
      // Signed out, the card's lockup is the heading, and the page adds none.
      const card = await harness.open(named(name), "desktop", "light", "signed-out");
      try {
        expect(await card.locator("h1").count(), name).toBe(1);
        expect(await card.locator(".welcome-card .page-header").count(), name).toBe(0);
      } finally {
        await card.close();
      }
    }

    const phone = await harness.open(named("sign-in"), "phone", "light", "signed-out");
    try {
      const small = await phone.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".lockup-small")].map((line) =>
          Math.round(
            line.getBoundingClientRect().height /
              Number.parseFloat(getComputedStyle(line).lineHeight),
          ),
        ),
      );
      // "Society" stood alone on a second line.
      expect(small).toEqual([1, 1]);
    } finally {
      await phone.close();
    }
  });
});
