// @vitest-environment node
/** What the design reviews measured of every screen at once, and the stylesheet they share (see `kit.ts`), kept from slipping back. */
import type { Page } from "playwright";
import { describe, expect, it, vi } from "vitest";
import { hasSignedOutState, SCREENS } from "../../screens/harness.ts";
import { stylesheet } from "../stylesheet.ts";
import { contrast, designHarness, named, parse, THEMES, token } from "./kit.ts";

const harness = designHarness(5228);

// Most tests here wait for one walk over every screen, which takes longer with each screen added
// and, on a slow runner, half as long again: 170 seconds grew past a limit of 300 and stopped a
// deploy. So the limit is on a drawing, which takes some five seconds, and names the screen that
// hangs; the one on a test only has to be longer than the whole walk can take.
const DRAWING_MS = 90_000;
vi.setConfig({ testTimeout: 20 * 60_000 });

/** What `work` gives, or a failure that says which drawing did not end. */
async function inTime<T>(what: string, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${what} was not drawn in ${DRAWING_MS / 1000} seconds`)),
      DRAWING_MS,
    );
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Every control on the page drawn with a dashed line, by its words or its tag (#371). */
const dashedControls = (page: Page) =>
  page.evaluate(() =>
    [
      ...document.querySelectorAll(
        'button, a, input, select, textarea, summary, label, [role="button"], [role="tab"], [role="menuitem"]',
      ),
    ]
      .filter((control) => {
        const style = getComputedStyle(control);
        const sides = ["Top", "Right", "Bottom", "Left"] as const;
        return (
          sides.some(
            (side) =>
              style[`border${side}Style`] === "dashed" &&
              Number.parseFloat(style[`border${side}Width`]) > 0,
          ) ||
          (style.outlineStyle === "dashed" && Number.parseFloat(style.outlineWidth) > 0)
        );
      })
      .map((control) => (control.textContent ?? "").trim().slice(0, 30) || control.tagName),
  );

/** Every control on the page that is filled with the pink ink, by its words or its class. */
const pinkControls = (page: Page) =>
  page.evaluate(() => {
    const probe = document.createElement("i");
    probe.style.color = "var(--pink)";
    document.body.append(probe);
    const pink = getComputedStyle(probe).color;
    probe.remove();
    return [...document.querySelectorAll('button, a.button, .chip, [role="button"]')]
      .filter((control) => getComputedStyle(control).backgroundColor === pink)
      .map((control) =>
        control.classList.contains("save-button")
          ? "Add"
          : (control.textContent ?? "").trim().slice(0, 30) || control.className,
      );
  });

/** Where the page and its title start, and which of the three layouts the page has. */
const edge = (page: Page) =>
  page.evaluate(() => {
    const root = document.querySelector(".content > :not(.visually-hidden)");
    const title = [
      ...document.querySelectorAll(".content .page-header h1, .content textarea.title-input"),
    ].find((h1) => h1.getBoundingClientRect().width > 1);
    // A title edited in place is a field: its words start inside its border and padding.
    const inset = (el: Element) => {
      if (!el.matches("textarea")) return 0;
      const field = getComputedStyle(el);
      return Number.parseFloat(field.borderLeftWidth) + Number.parseFloat(field.paddingLeft);
    };
    const content = document.querySelector(".content") as Element;
    const style = getComputedStyle(content);
    const box = content.getBoundingClientRect();
    const inner = {
      left: box.left + Number.parseFloat(style.paddingLeft),
      right: box.right - Number.parseFloat(style.paddingRight),
    };
    const at = root?.getBoundingClientRect();
    return {
      // Feeds runs its panes from edge to edge; the reader centres its text while the
      // details are closed. Every other page starts at the edge.
      kind: root?.matches(".periodicals")
        ? "panes"
        : root?.matches('.reader-page[data-details="closed"]')
          ? "text"
          : "page",
      left: at ? Math.round(at.left) : -1,
      title: title ? Math.round(title.getBoundingClientRect().left + inset(title)) : null,
      // How far the page sits from the middle of the room it has.
      offCentre: at ? Math.round(at.left - inner.left - (inner.right - at.right)) : 0,
    };
  });

interface Seen {
  /** What carries an overprint and may not: too small, or not a page's title. */
  overprint: string[];
  /** A heading that is neither a section's, a thing's name nor a label. */
  headings: string[];
  /** Every way back the screen draws. */
  backs: { name: string; text: string; round: boolean; first: boolean }[];
  /** How tall the page is. */
  tall: number;
  /** Every moment the screen names: what it says, and what it holds for a pointer and a machine. */
  times: { text: string; title: string | null; machine: string | null; lines: number }[];
  /** An item's text for reading, where the screen is the reader (#385). */
  reading: {
    /** The text's size and its column's width, in pixels. */
    size: number;
    column: number;
    /** Characters in each full line of its paragraphs. */
    lines: number[];
    /** Marks in code over a line break and indentation, and those of them that are painted. */
    gaps: number;
    painted: number;
    /** The radius of the code block's Copy button, against its height. */
    copy: { radius: number; height: number } | null;
    /** The facts under the title: what is written between them, and where each row starts. */
    meta: { written: string; rows: number; starts: number[]; title: number; cut: boolean };
  } | null;
}

/** What one screen shows of the three things this group holds the stylesheet to. */
const look = (page: Page, name: string): Promise<Seen> =>
  page.evaluate(
    ([screen]) => ({
      overprint: [...document.querySelectorAll("body *")]
        .filter((el) => {
          const style = getComputedStyle(el);
          const box = el.getBoundingClientRect();
          return (
            style.textShadow !== "none" &&
            box.width > 1 &&
            // Inherited by what is inside the title: count the one that sets it.
            getComputedStyle(el.parentElement as Element).textShadow === "none" &&
            // The membership card is a printed object with rules of its own (decision 390).
            !el.closest(".mc-section")
          );
        })
        .filter(
          (el) =>
            Number.parseFloat(getComputedStyle(el).fontSize) < 32 ||
            !el.matches(".page-header h1, textarea.title-input"),
        )
        .map(
          (el) =>
            `${screen}: ${el.tagName.toLowerCase()}.${el.className} at ${getComputedStyle(el).fontSize}`,
        ),
      headings: [...document.querySelectorAll(".content h2")]
        .filter((h2) => {
          const box = h2.getBoundingClientRect();
          return box.width > 1 && box.height > 1 && !h2.closest(".reader, .generated");
        })
        .map((h2) => {
          const style = getComputedStyle(h2);
          const size = Number.parseFloat(style.fontSize);
          const capitals = style.textTransform === "uppercase";
          // A section of a page (20), the name of a thing in a list or a card (16), or a
          // label in small capitals (11).
          const fits = capitals ? size === 11 : size === 20 || size === 16;
          return fits
            ? ""
            : `${screen}: "${(h2.textContent ?? "").trim().slice(0, 30)}" at ${size}${capitals ? " in capitals" : ""}`;
        })
        .filter(Boolean),
      backs: [...document.querySelectorAll(".content a")]
        .filter((a) => a.getBoundingClientRect().width > 1)
        .map((a) => ({
          name: a.getAttribute("aria-label") ?? "",
          text: (a.textContent ?? "").trim(),
          round: a.matches(".icon-button"),
          first: a.parentElement?.matches("nav.reader-bar") === true && !a.previousElementSibling,
        }))
        .filter((a) => a.name.startsWith("Back to") || /^[←‹<]/.test(a.text)),
      tall: document.documentElement.scrollHeight,
      times: [...document.querySelectorAll(".content time")]
        .filter((time) => time.getBoundingClientRect().width > 1)
        .map((time) => ({
          text: (time.textContent ?? "").trim(),
          title: time.getAttribute("title"),
          machine: time.getAttribute("datetime"),
          lines: time.getClientRects().length,
        })),
      reading: (() => {
        const text = document.querySelector<HTMLElement>(".reader-main .reader");
        const line = document.querySelector<HTMLElement>(".item-header .meta-line");
        const first = text?.querySelector<HTMLElement>(":scope > p");
        if (!text || !line || !first) return null;
        // Characters in every line of a paragraph but its last, which is as short as it ends.
        const lines: number[] = [];
        const range = document.createRange();
        for (const p of text.querySelectorAll(":scope > p")) {
          const rows = new Map<number, number>();
          const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const length = (node as Text).data.length;
            for (let at = 0; at < length; at++) {
              range.setStart(node, at);
              range.setEnd(node, at + 1);
              const box = range.getClientRects()[0];
              if (box) rows.set(Math.round(box.top), (rows.get(Math.round(box.top)) ?? 0) + 1);
            }
          }
          lines.push(
            ...[...rows.entries()]
              .sort(([a], [b]) => a - b)
              .map(([, count]) => count)
              .slice(0, -1),
          );
        }
        const gaps = [...text.querySelectorAll("pre mark.reader-highlight-gap")];
        const copy = text.querySelector<HTMLElement>(".reader-copy");
        const pieces = [...line.children].map((piece) => piece.getBoundingClientRect());
        const tops = [...new Set(pieces.map((box) => Math.round(box.top)))];
        return {
          size: Number.parseFloat(getComputedStyle(text).fontSize),
          column: Math.round(first.getBoundingClientRect().width * 10) / 10,
          lines,
          gaps: gaps.length,
          painted: gaps.filter((mark) => {
            const style = getComputedStyle(mark);
            return (
              style.backgroundColor !== "rgba(0, 0, 0, 0)" ||
              style.textDecorationLine !== "none" ||
              style.outlineStyle !== "none"
            );
          }).length,
          copy: copy
            ? {
                radius: Number.parseFloat(getComputedStyle(copy).borderTopLeftRadius),
                height: copy.getBoundingClientRect().height,
              }
            : null,
          meta: {
            written: line.textContent ?? "",
            rows: tops.length,
            // Where each row's first piece starts, from the line's own left edge.
            starts: tops.map(
              (top) =>
                Math.round(
                  (Math.min(
                    ...pieces.filter((box) => Math.round(box.top) === top).map((box) => box.left),
                  ) -
                    line.getBoundingClientRect().left) *
                    10,
                ) / 10,
            ),
            // Where the title starts, from where the first fact's words do.
            title: Math.round(
              (document.querySelector(".item-header h1")?.getBoundingClientRect().left ?? 0) -
                (line.querySelector("a, span")?.getBoundingClientRect().left ?? 0) -
                Number.parseFloat(getComputedStyle(line, null).getPropertyValue("--dot") || "0") *
                  Number.parseFloat(getComputedStyle(line).fontSize),
            ),
            cut: getComputedStyle(line).clipPath.startsWith("inset("),
          },
        };
      })(),
    }),
    [name],
  );

/** What the walk over every screen reads on one: the stylesheet's rules, then where it starts. */
interface Drawn extends Seen {
  dashed: string[];
  pink: string[];
  /** The app's shell is shown: the sidebar or the phone's bar. */
  shell: boolean;
  /** Where the page and its title start at three window widths, on a signed-in desktop. */
  edges: { width: number; at: Awaited<ReturnType<typeof edge>> }[];
}

/** One screen at one size, read for every group below. */
async function drawn(
  screen: (typeof SCREENS)[number],
  size: "desktop" | "phone",
  state: (typeof SCREENS)[number]["states"][number],
): Promise<[string, Drawn]> {
  const page = await harness.open(screen, size, "light", state);
  try {
    const seen = await look(page, screen.name);
    const dashed = size === "desktop" ? await dashedControls(page) : [];
    const pink = await pinkControls(page);
    const shell = (await page.locator(".sidebar, .topbar").count()) > 0;
    const edges: Drawn["edges"] = [];
    if (size === "desktop" && !hasSignedOutState(screen))
      for (const width of [1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        edges.push({ width, at: await edge(page) });
      }
    return [screen.name, { ...seen, dashed, pink, shell, edges }];
  } finally {
    await page.close();
  }
}

/**
 * Every screen of the harness, light, in its ready state (or its first), on a desktop and on a
 * phone, a few at a time. Each screen is drawn once at each size and every group below reads that
 * drawing (#480): the reading is done first, and the window is resized for the edges last.
 */
async function everyScreen(size: "desktop" | "phone"): Promise<[name: string, seen: Drawn][]> {
  const found: [string, Drawn][] = [];
  const queue = [...SCREENS];
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let screen = queue.shift(); screen; screen = queue.shift()) {
        const state = screen.states.includes("ready") ? "ready" : screen.states[0];
        if (!state) continue;
        found.push(await inTime(`${screen.name} (${size})`, drawn(screen, size, state)));
      }
    }),
  );
  return found.sort(([a], [b]) => a.localeCompare(b));
}

// One walk is read by several groups below: drawing each screen once for each of them kept the
// runner busy enough to time out the walks beside it (#480).
let walked:
  | Promise<
      Record<"desktop" | "phone", [string, Seen][]> & {
        drawn: Record<"desktop" | "phone", [string, Drawn][]>;
      }
    >
  | undefined;

const walk = () => {
  walked ??= (async () => {
    const desktop = await everyScreen("desktop");
    const phone = await everyScreen("phone");
    return { desktop, phone, drawn: { desktop, phone } };
  })();
  return walked;
};

describe("a dashed line means something is not here (#371)", () => {
  /**
   * Every rule of the stylesheet that draws a dashed line, with what is not there (decision 793).
   * A solid line holds what the library has; a control is never dashed, pressable or not.
   */
  const DASHED: Record<string, string> = {
    ".empty": "nothing here yet",
    ".drop-overlay": "the place a dropped file lands",
    ".drop-area": "the place a dropped file lands",
    ".card.bulletin-card[data-outcome]": "a card that left the board",
    ".chat-message.from-assistant": "a question from outside the library",
    ".chat-outside": "words from outside the library",
    '.content .reader mark.reader-highlight[data-highlight^="waiting-"], .pdf-highlight[data-highlight^="waiting-"]':
      "a highlight not sent yet",
  };

  it("is drawn only by the rules listed here", () => {
    const css = stylesheet();
    const dashed = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(([, , body]) => /\bdashed\b/.test(body ?? ""))
      .map(([, selector]) => (selector ?? "").trim().replace(/\s+/g, " "));
    expect(dashed.sort()).toEqual(Object.keys(DASHED).sort());
  });

  it("is never the outline of a control, on any screen", async () => {
    const { drawn } = await walk();
    const found = drawn.desktop.flatMap(([name, seen]) =>
      seen.dashed.map((control) => `${name}: ${control}`),
    );
    expect(found).toEqual([]);
  });

  it("draws a button that cannot be pressed solid and quiet, and the file button as a button", async () => {
    for (const theme of THEMES) {
      const page = await harness.open(named("add-dialog"), "desktop", theme, "ready");
      try {
        const save = page.getByRole("button", { name: "Save", exact: true });
        expect(await save.isDisabled(), theme).toBe(true);
        const drawn = await save.evaluate((button) => {
          const style = getComputedStyle(button);
          return { line: style.borderTopStyle, cursor: style.cursor, shadow: style.boxShadow };
        });
        expect(drawn, theme).toEqual({ line: "solid", cursor: "not-allowed", shadow: "none" });
        // The drop area keeps its dashes, and the button inside it reads as a button.
        expect(
          await page
            .locator(".drop-area")
            .evaluate((area) => getComputedStyle(area).borderTopStyle),
        ).toBe("dashed");
        expect(
          await page.locator(".upload").evaluate((label) => getComputedStyle(label).borderTopStyle),
        ).toBe("solid");
      } finally {
        await page.close();
      }
    }
  });

  it("gives a note a solid pink edge, the member's own mark", async () => {
    const page = await harness.open(named("reader-details"), "desktop", "light", "ready");
    try {
      const note = page.locator(".note-body").first();
      const edge = await note.evaluate((body) => {
        const style = getComputedStyle(body);
        return { line: style.borderTopStyle, colour: style.borderTopColor };
      });
      expect(edge.line).toBe("solid");
      expect(parse(edge.colour)).toEqual(await token(page, "--pink"));
    } finally {
      await page.close();
    }
  });
});

describe("pink is Add and what is the member's own (#363)", () => {
  it("fills no button but Add inside the app, and one button on the card when signed out", async () => {
    const { drawn } = await walk();
    const wrong: string[] = [];
    for (const size of ["desktop", "phone"] as const)
      for (const [name, seen] of drawn[size]) {
        // Signed out there is no Add: the card's one button is the screen's pink.
        const right = seen.shell
          ? seen.pink.every((pink) => pink === "Add")
          : seen.pink.length <= 1;
        if (!right) wrong.push(`${name}, ${size}: ${seen.pink.join(" | ")}`);
      }
    expect(wrong).toEqual([]);
  });

  it("keeps the signed-out card's button quiet while it cannot be pressed, under the pointer too", async () => {
    const page = await harness.open(named("sign-in"), "desktop", "light", "signed-out");
    try {
      const button = page.locator(".welcome button").first();
      const pink = await token(page, "--pink");
      expect(parse(await button.evaluate((b) => getComputedStyle(b).backgroundColor))).toEqual(
        pink,
      );
      await button.evaluate((b) => {
        (b as HTMLButtonElement).disabled = true;
      });
      await button.hover({ force: true });
      const drawn = await button.evaluate((b) => {
        const style = getComputedStyle(b);
        return { fill: style.backgroundColor, shadow: style.boxShadow, cursor: style.cursor };
      });
      expect(parse(drawn.fill)).not.toEqual(pink);
      expect(drawn.shadow).toBe("none");
      expect(drawn.cursor).toBe("not-allowed");
    } finally {
      await page.close();
    }
  });

  it("draws what is chosen one way: filled with the blue", async () => {
    const chosen: [screen: string, selector: string][] = [
      ["encyclopedia", ".chips.kinds .chip.filled"],
      ["periodicals-entry", '.segmented button[aria-pressed="true"]'],
      ["search", 'button.chip[aria-pressed="true"]'],
      ["activity", 'button.chip[aria-pressed="true"]'],
      ["reader-details", '.reader-rail button.chip[aria-pressed="true"]'],
    ];
    for (const theme of THEMES) {
      for (const [name, selector] of chosen) {
        const page = await harness.open(named(name), "desktop", theme, "ready");
        try {
          const drawn = await page
            .locator(selector)
            .first()
            .evaluate((chip) => {
              const style = getComputedStyle(chip);
              return { fill: style.backgroundColor, words: style.color };
            });
          const where = `${name}, ${theme}`;
          expect(parse(drawn.fill), where).toEqual(await token(page, "--action"));
          expect(parse(drawn.words), where).toEqual(await token(page, "--on-action"));
        } finally {
          await page.close();
        }
      }
    }
  });

  it("keeps a filled button's words at 4.5:1 or more, under the pointer too", async () => {
    for (const theme of THEMES) {
      // The Writing desk's New draft: the Encyclopedia's Search button, measured here first, left
      // with #387.
      const page = await harness.open(named("desk"), "desktop", theme, "ready");
      try {
        const filled = page.getByRole("button", { name: "New draft…", exact: true });
        const fills = [await filled.evaluate((b) => getComputedStyle(b).backgroundColor)];
        await filled.hover();
        fills.push(await filled.evaluate((b) => getComputedStyle(b).backgroundColor));
        expect(fills[0], theme).not.toBe(fills[1]);
        const words = parse(await filled.evaluate((b) => getComputedStyle(b).color));
        for (const fill of fills) {
          expect(contrast(words, parse(fill as string)), theme).toBeGreaterThanOrEqual(4.5);
        }
      } finally {
        await page.close();
      }
    }
  });

  it("prints links in the blue in both themes, never in pink", async () => {
    for (const theme of THEMES) {
      // The Archive ends on a link in a sentence: "Deleted items wait in Deleted…".
      const page = await harness.open(named("library-stacks"), "desktop", theme, "ready");
      try {
        const [red, , blue] = parse(
          await page
            .locator(".list-foot a")
            .first()
            .evaluate((link) => getComputedStyle(link).color),
        );
        // Blue leads in an ink, red in the pink.
        expect(blue, theme).toBeGreaterThan(red);
      } finally {
        await page.close();
      }
    }
  });
});

describe("every page starts at one left edge (#362)", () => {
  it("starts every page and its title at the same place, at three window widths", async () => {
    const starts = new Map<number, Map<number, string[]>>();
    const wrong: string[] = [];
    const { drawn } = await walk();
    for (const [name, seen] of drawn.desktop) {
      for (const { width, at } of seen.edges) {
        if (at.kind === "panes") continue;
        if (at.kind === "text") {
          if (Math.abs(at.offCentre) > 1)
            wrong.push(`${name} at ${width}: the text is ${at.offCentre} px off centre`);
          continue;
        }
        const places = starts.get(width) ?? new Map<number, string[]>();
        starts.set(width, places);
        places.set(at.left, [...(places.get(at.left) ?? []), name]);
        if (at.title !== null && at.title !== at.left)
          wrong.push(`${name} at ${width}: the title starts at ${at.title}`);
      }
    }
    expect(wrong).toEqual([]);
    for (const [width, places] of starts) {
      const seen = [...places].map(([left, names]) => `${left}: ${names.length} screens`);
      expect(seen, `${width} wide`).toHaveLength(1);
    }
    // Beside the sidebar and the page's own margin, and in the middle of a wide window.
    expect([...(starts.get(1440)?.keys() ?? [])]).toEqual([312]);
    expect([...(starts.get(1920)?.keys() ?? [])]).toEqual([498]);
  });

  it("starts the words of a title edited in place at that edge too", async () => {
    // A draft's title is a field, 10 px of border and padding wide. A Collection's name was one
    // until #389: it is a title now, and starts there like every other.
    for (const [name, fields] of [
      ["draft", 1],
      ["collection", 0],
    ] as const) {
      const page = await harness.open(named(name), "desktop", "light", "ready");
      try {
        const at = await edge(page);
        expect(await page.locator("textarea.title-input").count(), name).toBe(fields);
        expect(at.title, name).toBe(at.left);
        expect(at.left, name).toBe(312);
      } finally {
        await page.close();
      }
    }
  });

  it("keeps two widths: one to read at, and a wide one for a page with a second column", async () => {
    const widths = new Map<number, string[]>();
    for (const name of [
      "library-reading",
      "encyclopedia",
      "encyclopedia-page",
      "chat",
      "bulletin",
      "collections",
      "search",
      "activity",
      "membership",
      "desk",
      "reader-details",
    ]) {
      const page = await harness.open(named(name), "desktop", "light", "ready");
      try {
        await page.setViewportSize({ width: 1920, height: 900 });
        const width = await page
          .locator(".content > :not(.visually-hidden)")
          .first()
          .evaluate((root) => Math.round(root.getBoundingClientRect().width));
        widths.set(width, [...(widths.get(width) ?? []), name]);
      } finally {
        await page.close();
      }
    }
    expect([...widths.keys()].sort((a, b) => a - b)).toEqual([760, 1180]);
  });
});

describe("a title edited in place stays a title on a touch screen (#359)", () => {
  it("draws a Collection's name and a draft's title at a title's size on a phone and an iPad", async () => {
    // The rule that keeps the iPhone from zooming into a field (16px) once caught a Collection's
    // name, which is a title to read since #389. A draft's title is still a field: a size
    // smaller on a phone, and still a title.
    for (const [name, title, least] of [
      ["collection", ".page-header h1", { phone: 28, tablet: 32, desktop: 32 }],
      ["draft", "textarea.title-input", { phone: 20, tablet: 28, desktop: 28 }],
    ] as const) {
      for (const size of ["phone", "tablet", "desktop"] as const) {
        const page = await harness.open(named(name), size, "light", "ready");
        try {
          const drawn = await page.locator(title).evaluate((element) => ({
            size: Number.parseFloat(getComputedStyle(element).fontSize),
            height: element.getBoundingClientRect().height,
          }));
          expect(drawn.size, `${name} on a ${size}`).toBeGreaterThanOrEqual(least[size]);
          if (size !== "desktop" && name === "draft")
            expect(drawn.height, `${name} on a ${size}`).toBeGreaterThanOrEqual(44);
        } finally {
          await page.close();
        }
      }
    }
  });
});

describe("type sizes are tokens, and metadata steps back by its ink (#372)", () => {
  it("sets every font size from a type token, or as an em of the text around it", () => {
    const css = stylesheet();
    const tokens = new Set(
      [...css.matchAll(/(--text-[a-z-]+)\s*:/g)].map(([, name]) => name ?? ""),
    );
    // The scale (decision 796). A size that fits none of these is a new decision, not a new number.
    expect([...tokens].sort()).toEqual(
      [
        "--text-overline",
        "--text-meta",
        "--text-small",
        "--text-label",
        "--text-body",
        "--text-title",
        "--text-prose",
        "--text-reading",
        "--text-reading-l",
        "--text-heading",
        "--text-display-s",
        "--text-display-m",
        "--text-display-l",
      ].sort(),
    );
    const wrong: string[] = [];
    const used = new Set<string>();
    for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      for (const [, property, value] of (body ?? "").matchAll(
        /(?:^|[;\s])(font-size|font)\s*:\s*([^;]+);/g,
      )) {
        const size = (value ?? "").trim();
        const token = size.match(/var\((--text-[a-z-]+)\)/)?.[1];
        if (token) used.add(token);
        const fits =
          property === "font"
            ? size === "inherit" || (token !== undefined && tokens.has(token))
            : (token !== undefined && tokens.has(token) && size === `var(${token})`) ||
              /^\d*\.?\d+em$/.test(size);
        if (!fits) wrong.push(`${(selector ?? "").trim().replace(/\s+/g, " ")}: ${size}`);
      }
    }
    expect(wrong).toEqual([]);
    // And none is kept that nothing uses.
    expect([...tokens].filter((name) => !used.has(name))).toEqual([]);
  });

  it("follows the size of text set in the browser, and is as it was at the usual one (#967)", async () => {
    const pixels = [...stylesheet().matchAll(/(--text-[a-z-]+)\s*:\s*([^;]+);/g)].filter(
      ([, , value]) => /\dpx/.test(value ?? ""),
    );
    expect(pixels.map(([, name]) => name)).toEqual([]);
    for (const [set, sizes] of [
      [16, { overline: 11, label: 14, body: 15, title: 16, reading: 19, "display-m": 32 }],
      [
        20,
        { overline: 13.75, label: 17.5, body: 18.75, title: 20, reading: 23.75, "display-m": 40 },
      ],
    ] as const) {
      const page = await harness.open(
        named("library-reading"),
        "desktop",
        "light",
        "ready",
        undefined,
        set,
      );
      try {
        const drawn = await page.evaluate((names) => {
          const probe = document.body.appendChild(document.createElement("i"));
          const found = names.map((name) => {
            probe.style.fontSize = `var(--text-${name})`;
            return [name, Number.parseFloat(getComputedStyle(probe).fontSize)];
          });
          probe.remove();
          return Object.fromEntries(found);
        }, Object.keys(sizes));
        expect(drawn, `text set to ${set} px`).toEqual(sizes);
      } finally {
        await page.close();
      }
    }
  });

  it("folds the reader's bar sooner where text is larger (#967)", async () => {
    const shown = async (set: number) => {
      const page = await harness.open(
        named("reader-article"),
        "phone",
        "light",
        "ready",
        undefined,
        set,
      );
      try {
        return await page.locator(".reader-bar button.small:visible").count();
      } finally {
        await page.close();
      }
    };
    expect(await shown(20)).toBeLessThan(await shown(16));
  });

  // A page that was saved without a title is named by its address, one word longer than a phone.
  it("breaks a title that is an address, and the page never scrolls sideways for it", async () => {
    for (const name of [
      "library-reading",
      "encyclopedia",
      "encyclopedia-page",
      "encyclopedia-revision",
      "encyclopedia-topic",
      "chat",
      "bulletin",
      "activity",
    ]) {
      const page = await harness.open(named(name), "phone", "light", "ready");
      try {
        const [titles, sideways] = await page.evaluate(() => {
          const links = [
            ".item-title",
            ".tile-title",
            ".source-title a",
            ".activity-summary a",
            ".card-refs a",
            ".card-quote-from a",
            ".citation-line a",
            ".rail-links a",
            ".prose a:not(.cite a)",
          ];
          const found = document.querySelectorAll(links.join());
          for (const title of found)
            title.textContent = `https://example.com/${"a_title_that_is_one_word_".repeat(4)}`;
          const { scrollWidth, clientWidth } = document.documentElement;
          return [found.length, scrollWidth - clientWidth] as const;
        });
        expect(titles, name).toBeGreaterThan(0);
        expect(sideways, `${name}: sideways`).toBeLessThanOrEqual(0);
      } finally {
        await page.close();
      }
    }
  });

  it("prints metadata in an ink a title stands 1.6 to 1 above, still readable on paper", async () => {
    for (const theme of THEMES) {
      const page = await harness.open(named("library-reading"), "desktop", theme, "ready");
      try {
        const ink = await token(page, "--ink");
        const muted = await token(page, "--ink-muted");
        expect(contrast(ink, muted), `${theme}: a title against metadata`).toBeGreaterThanOrEqual(
          1.6,
        );
        for (const surface of ["--paper", "--paper-raised"]) {
          expect(
            contrast(muted, await token(page, surface)),
            `${theme}: metadata on ${surface}`,
          ).toBeGreaterThanOrEqual(4.5);
        }
        // What the owner sees: a row's title and the line under it.
        const row = await page
          .locator(".lib-row")
          .first()
          .evaluate((li) => {
            const title = li.querySelector(".item-title") as Element;
            const meta = li.querySelector(".meta") as Element;
            return {
              title: getComputedStyle(title).color,
              meta: getComputedStyle(meta).color,
              weight: Number(getComputedStyle(meta).fontWeight),
            };
          });
        expect(contrast(parse(row.title), parse(row.meta)), theme).toBeGreaterThanOrEqual(1.6);
        expect(row.weight, `${theme}: metadata is not bold`).toBeLessThanOrEqual(500);
      } finally {
        await page.close();
      }
    }
  });

  it("keeps small type off the phone: little of a page is under 13 pixels", async () => {
    // The review counted 45 to 68% of these pages' characters under 13px on a phone.
    for (const name of ["library-reading", "encyclopedia", "activity", "periodicals", "bulletin"]) {
      const page = await harness.open(named(name), "phone", "light", "ready");
      try {
        const share = await page.evaluate(() => {
          let small = 0;
          let all = 0;
          const walker = document.createTreeWalker(
            document.querySelector(".content") as Element,
            NodeFilter.SHOW_TEXT,
          );
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const parent = node.parentElement;
            const length = (node.textContent ?? "").trim().length;
            if (!parent || !length) continue;
            const box = parent.getBoundingClientRect();
            if (box.width < 2 || box.height < 2) continue;
            all += length;
            if (Number.parseFloat(getComputedStyle(parent).fontSize) < 13) small += length;
          }
          return all ? small / all : 0;
        });
        expect(share, name).toBeLessThan(0.1);
      } finally {
        await page.close();
      }
    }
  });

  it("sizes a heading inside text that is read by the text, none smaller than a deeper one", async () => {
    const page = await harness.open(named("reader-article"), "desktop", "light", "ready");
    try {
      const sizes = await page.evaluate(() => {
        const reader = document.querySelector(".content .reader") as HTMLElement;
        const size = (tag: string) => {
          const probe = document.createElement(tag);
          probe.textContent = "A heading";
          reader.append(probe);
          const px = Number.parseFloat(getComputedStyle(probe).fontSize);
          probe.remove();
          return px;
        };
        return {
          text: Number.parseFloat(getComputedStyle(reader).fontSize),
          headings: ["h1", "h2", "h3", "h4", "h5", "h6"].map(size),
          title: Number.parseFloat(
            getComputedStyle(document.querySelector(".reader-main h1") as Element).fontSize,
          ),
        };
      });
      expect(sizes.text).toBe(19);
      const [h1, h2, h3, h4, h5, h6] = sizes.headings as [
        number,
        number,
        number,
        number,
        number,
        number,
      ];
      // A text may hold headings of the first level (#961): above the second, under the page's title.
      expect(h1).toBeGreaterThan(h2);
      expect(h1).toBeLessThan(sizes.title);
      expect(h2).toBeGreaterThan(h3);
      expect(h3).toBeGreaterThanOrEqual(sizes.text);
      expect(h4).toBeLessThanOrEqual(h3);
      expect(Math.min(h4, h5, h6)).toBeGreaterThanOrEqual(16);
    } finally {
      await page.close();
    }
  });
});

describe("the stylesheet keeps the design system's word (#383)", () => {
  it("draws no blur and no soft shadow", () => {
    const css = stylesheet();
    expect(css).not.toMatch(/backdrop-filter|blur\(/);
    const soft = [...css.matchAll(/box-shadow\s*:\s*([^;]+);/g)]
      .map(([, value]) => (value ?? "").trim())
      .filter((value) => {
        if (value === "none" || /^var\(--offset(-selected)?\)$/.test(value)) return false;
        // x, y, then blur: a hard shadow has none, or 0.
        const lengths = value.match(/-?\d*\.?\d+(px)?(?=\s|$)/g) ?? [];
        return lengths.length < 2 || Number.parseFloat(lengths[2] ?? "0") !== 0;
      });
    expect(soft).toEqual([]);
  });

  it("keeps the overprint for a page's title at display size, on every screen", async () => {
    const screens = await walk();
    for (const size of ["desktop", "phone"] as const)
      expect(
        screens[size].flatMap(([, seen]) => seen.overprint),
        size,
      ).toEqual([]);
  });

  it("has one section heading and one label, and no heading in capitals between them", async () => {
    const { desktop } = await walk();
    expect(desktop.flatMap(([, seen]) => seen.headings)).toEqual([]);
  });

  it("goes back one way: the round arrow that opens a page's bar", async () => {
    const { desktop } = await walk();
    const backs = desktop.flatMap(([name, seen]) => seen.backs.map((a) => `${name}: ${a.name}`));
    const wrong = desktop.flatMap(([name, seen]) =>
      seen.backs
        .filter((a) => !a.name.startsWith("Back to") || !a.round || !a.first)
        .map((a) => `${name}: ${a.name || a.text}`),
    );
    expect(wrong).toEqual([]);
    // An item, an Encyclopedia page, a Collection, a draft and an entry all have one.
    for (const place of ["the Library", "the Encyclopedia", "Collections", "the Writing desk"])
      expect(
        backs.some((back) => back.endsWith(`Back to ${place}`)),
        place,
      ).toBe(true);
  });

  it("says every date and age one way, with the exact moment behind it (#380)", async () => {
    // The review found "Dec 9, 2026, 7:00 AM", "12/11/2026" and "12/7/2026, 9:00:00 AM" in one
    // app. An age is relative for a week, then a day; a row under a day's heading says its time.
    const FORMS =
      /^(just now|\d+ (min|h|d) ago|[A-Z][a-z]{2} \d{1,2}(, \d{4})?|\d{1,2}:\d{2} [AP]M)$/;
    const screens = await walk();
    for (const size of ["desktop", "phone"] as const) {
      const times = screens[size].flatMap(([name, seen]) =>
        seen.times.map((time) => ({ name, ...time })),
      );
      expect(
        times.filter((time) => !FORMS.test(time.text)).map((time) => `${time.name}: ${time.text}`),
        size,
      ).toEqual([]);
      expect(
        times
          .filter((time) => !time.title || Number.isNaN(Date.parse(time.machine ?? "")))
          .map((time) => `${time.name}: ${time.text}`),
        size,
      ).toEqual([]);
      // "Change rows break in the middle of a date" (#387): a date stays on one line.
      expect(
        times.filter((time) => time.lines > 1).map((time) => `${time.name}: ${time.text}`),
        size,
      ).toEqual([]);
      // The Library, Feeds, the Bulletin, Chat, the Encyclopedia, the Writing desk, the
      // activity log and the Librarian's runs all say when.
      for (const place of [
        "library-reading",
        "periodicals",
        "bulletin",
        "chat",
        "encyclopedia",
        "encyclopedia-page",
        "desk",
        "activity",
        "membership-runs",
      ])
        expect(
          times.some((time) => time.name === place),
          `${size}: ${place}`,
        ).toBe(true);
    }
  });

  it("sets an article in lines of 60 to 70 characters, at each size the reader may choose (#385)", async () => {
    // The review counted the lines of the 680-pixel column: they ran to 79 characters on average,
    // and the design system asks for 60 to 70.
    const { desktop, phone } = await walk();
    const reading = (screens: [string, Seen][], name: string) => {
      const seen = screens.find(([screen]) => screen === name)?.[1].reading;
      if (!seen) throw new Error(`${name} shows no text for reading`);
      return seen;
    };
    const mean = (lines: number[]) => lines.reduce((sum, n) => sum + n, 0) / lines.length;
    const article = reading(desktop, "reader-article");
    expect(article.size).toBe(19);
    expect(article.column).toBe(570);
    expect(article.lines.length).toBeGreaterThan(30);
    expect(mean(article.lines)).toBeGreaterThanOrEqual(60);
    expect(mean(article.lines)).toBeLessThanOrEqual(70);
    // With its details open the text keeps its column.
    expect(reading(desktop, "reader-details").column).toBe(570);
    // Large, in wide lines: the column grows with the text, so a line holds as much as today's
    // 680 pixels did at 19, about 80 characters, which is what "wide" is asked for.
    const large = reading(desktop, "reader-text");
    expect(large.size).toBe(22);
    expect(large.column).toBeCloseTo(787.6, 0);
    expect(mean(large.lines)).toBeGreaterThan(74);
    expect(mean(large.lines)).toBeLessThan(84);
    // On a phone the column is the window: the size is the reader's, and no line is made longer.
    expect(reading(phone, "reader-text").size).toBe(22);
    expect(reading(phone, "reader-text").column).toBe(reading(phone, "reader-article").column);
  });

  it("marks code and not the room before it, and draws Copy as a pill (#385)", async () => {
    const { desktop } = await walk();
    const seen = desktop.find(([screen]) => screen === "reader-article")?.[1].reading;
    // The demo article's highlight runs over three lines of code: two breaks with indentation.
    expect(seen?.gaps).toBeGreaterThanOrEqual(2);
    expect(seen?.painted).toBe(0);
    expect(seen?.copy?.radius).toBeGreaterThanOrEqual((seen?.copy?.height ?? 0) / 2);
  });

  it("never ends or begins a row of an item's facts with a dot (#385)", async () => {
    const screens = await walk();
    for (const size of ["desktop", "phone"] as const) {
      const seen = screens[size].find(([screen]) => screen === "reader-article")?.[1].reading;
      if (!seen) throw new Error("the reader shows no facts");
      // No dot is written: each is drawn before its fact, and the line is cut where a row's first
      // dot falls, so every row starts with words, under the title's first letter.
      expect(seen.meta.written, size).not.toContain("·");
      expect(seen.meta.cut, size).toBe(true);
      expect(seen.meta.starts, size).toEqual(seen.meta.starts.map(() => 0));
      expect(Math.abs(seen.meta.title), size).toBeLessThanOrEqual(1);
    }
    // On the phone the four facts take two rows; on the review's phone the first ended in a dot.
    expect(
      screens.phone.find(([screen]) => screen === "reader-article")?.[1].reading?.meta.rows,
    ).toBe(2);
  });

  it("keeps the reader's bar inside a phone 320 pixels wide, and a PDF's inside any phone (#385)", async () => {
    // The review's 320-pixel phone scrolled sideways under the bar, and a PDF's bar, with its
    // region capture, ran 50 pixels past a phone of 390.
    const sideways = async (path: string, width?: number) => {
      const page = await harness.open(
        { name: path, path, states: ["ready"] },
        "phone",
        "light",
        "ready",
        async (page) => {
          if (width) await page.setViewportSize({ width, height: 700 });
        },
      );
      try {
        await page.locator("nav.reader-bar").waitFor();
        return await page.evaluate(() => {
          const bar = document.querySelector("nav.reader-bar") as HTMLElement;
          const edge = bar.getBoundingClientRect().right;
          return {
            page: document.documentElement.scrollWidth - innerWidth,
            past: Math.max(
              0,
              ...[...bar.children].map((el) => Math.round(el.getBoundingClientRect().right - edge)),
            ),
            buttons: [...bar.querySelectorAll(":scope > button")].map((b) =>
              (b.textContent ?? "").trim(),
            ),
          };
        });
      } finally {
        await page.close();
      }
    };
    expect(await sideways("/items/a1", 320)).toEqual({
      page: 0,
      past: 0,
      buttons: ["Mark as read", "Details"],
    });
    expect(await sideways("/items/a1", 375)).toEqual({
      page: 0,
      past: 0,
      buttons: ["Mark as read", "Details"],
    });
    // From 390 pixels both moves are in the bar, each on one line.
    expect(await sideways("/items/a1", 390)).toEqual({
      page: 0,
      past: 0,
      buttons: ["Mark as read", "Archive", "Details"],
    });
    expect(await sideways("/items/p1")).toEqual({
      page: 0,
      past: 0,
      buttons: ["Mark as read", "Archive", "Details"],
    });
  });

  it("gives a highlight in the details its words and one More button (#385)", async () => {
    // The review counted three outlined pills under every highlight, all the time, and Delete
    // weighed the same as the others.
    const page = await harness.open(named("reader-details"), "desktop", "light", "ready");
    try {
      const rows = await page.evaluate(() =>
        [...document.querySelectorAll(".reader-rail li.mark-row")].map((row) =>
          [...row.querySelectorAll("button")]
            .filter((button) => button.getClientRects().length > 0)
            .map((button) =>
              button.classList.contains("quote-link")
                ? "the quote"
                : (button.getAttribute("aria-label") ?? (button.textContent ?? "").trim()),
            ),
        ),
      );
      expect(rows.length).toBeGreaterThanOrEqual(2);
      for (const row of rows) expect(row).toEqual(["the quote", "More for this highlight"]);
      // Delete is in the menu, last and marked as the one that cannot be taken back lightly.
      await page.getByRole("button", { name: "More for this highlight" }).first().click();
      const menu = await page.evaluate(() =>
        [...document.querySelectorAll(".reader-rail .menu-items > button")].map((button) => ({
          name: (button.textContent ?? "").trim(),
          danger: button.classList.contains("danger"),
        })),
      );
      expect(menu.at(-1)).toEqual({ name: "Delete highlight", danger: true });
      expect(menu.filter((entry) => entry.danger && entry.name !== "Remove note")).toHaveLength(1);
    } finally {
      await page.close();
    }
  });

  it("finds a Collection by name where a library has more than the details show (#385)", async () => {
    // The review's details listed every Collection as a chip: fine for three, not for thirty.
    // The demo library here has eleven, and "ag" was typed.
    const page = await harness.open(named("reader-collections"), "desktop", "light", "ready");
    try {
      const seen = () =>
        page.evaluate(() => {
          const rail = document.querySelector(".reader-rail") as HTMLElement;
          const form = rail.querySelector(".chip-form") as HTMLElement;
          return {
            chips: [...rail.querySelectorAll("button.chip")]
              .filter((chip) => chip.getClientRects().length > 0)
              .map((chip) => (chip.textContent ?? "").trim()),
            said: (rail.querySelector(".chip-count")?.textContent ?? "").trim(),
            // The picker is part of the details, not a layer over them.
            inFlow: getComputedStyle(form).position === "static",
          };
        });
      expect(await seen()).toEqual({
        chips: ["Agent design", "Agents at work"],
        said: "",
        inFlow: true,
      });
      // With nothing typed: the item's own Collection and what the Librarian suggests, and a
      // count of the rest instead of a chip for each.
      await page.getByRole("textbox", { name: "Find or name a Collection" }).fill("");
      const idle = await seen();
      expect(idle.chips.length).toBeLessThan(11);
      expect(idle.chips).toContain("Agent design");
      expect(idle.said).toBe(`${11 - idle.chips.length} more. Type a name to find one.`);
    } finally {
      await page.close();
    }
  });

  it("gives a video a page's width, and keeps the transcript in sight under the player (#385)", async () => {
    // The review's player was held to the text's column, and everything about the video (the
    // player, the transcript's status, the scenes) stayed in place over the transcript.
    const page = await harness.open(named("reader-video"), "desktop", "light", "ready");
    try {
      const seen = () =>
        page.evaluate(() => {
          const box = (selector: string) =>
            (document.querySelector(selector) as HTMLElement).getBoundingClientRect();
          const media = document.querySelector(".reader-media") as HTMLElement;
          return {
            page: Math.round(box(".reader-page").width),
            text: Math.round(box('[data-testid="reader"]').width),
            player: Math.round(box(".video-frame").height),
            held: [...media.children].map((child) => child.className),
            under: Math.round(innerHeight - media.getBoundingClientRect().bottom),
            top: Math.round(media.getBoundingClientRect().top),
            window: innerHeight,
          };
        });
      const start = await seen();
      expect(start.page).toBe(760);
      expect(start.text).toBe(570);
      expect(start.held).toEqual(["video-frame", "capture-actions"]);
      // Scrolled into the transcript, the player stays under the bar, and at least two fifths
      // of the window are the transcript's.
      await page.evaluate(() => scrollTo(0, 500));
      const read = await seen();
      expect(read.top).toBeLessThanOrEqual(60);
      expect(read.under).toBeGreaterThanOrEqual(read.window * 0.4);
      // A low window: the player gives way, never more than about half of the height.
      await page.setViewportSize({ width: 1440, height: 620 });
      const low = await seen();
      expect(low.player).toBeLessThanOrEqual(low.window * 0.48 + 1);
      // The scenes are rows: no bullet, the times in a column of their own, each a plain link.
      const scenes = await page.evaluate(() =>
        [...document.querySelectorAll(".visual-notes > li")].map((row) => {
          const time = row.querySelector("button") as HTMLElement;
          const words = row.querySelector("span") as HTMLElement;
          const style = getComputedStyle(time);
          return {
            bullet: getComputedStyle(row).listStyleType,
            framed: style.borderTopWidth !== "0px" || style.backgroundColor !== "rgba(0, 0, 0, 0)",
            time: Math.round(time.getBoundingClientRect().right),
            words: Math.round(words.getBoundingClientRect().left),
          };
        }),
      );
      expect(scenes.length).toBeGreaterThanOrEqual(3);
      for (const scene of scenes) {
        expect(scene).toEqual({ ...scenes[0], bullet: "none", framed: false });
        expect(scene.words).toBeGreaterThan(scene.time);
      }
    } finally {
      await page.close();
    }
  });

  it("keeps every part of Membership under 3,500 pixels, with the one way back on a phone (#368)", async () => {
    // The review measured one page of 8,329 pixels. The demo profile has 63 interests.
    const screens = await walk();
    const parts = (size: "desktop" | "phone") =>
      screens[size].filter(([name]) => name.startsWith("membership"));
    for (const size of ["desktop", "phone"] as const) {
      // The card, and the seven other parts (the account's part is drawn four times).
      expect(parts(size).length, size).toBeGreaterThanOrEqual(11);
      expect(
        parts(size)
          .filter(([, seen]) => seen.tall >= 3500)
          .map(([name, seen]) => `${name}: ${seen.tall}`),
        size,
      ).toEqual([]);
    }
    // Beside the list of parts nothing leads back; on a phone a part is a page, with the arrow.
    expect(parts("desktop").flatMap(([, seen]) => seen.backs)).toEqual([]);
    for (const [name, seen] of parts("phone"))
      expect(seen.backs, name).toEqual(
        name === "membership"
          ? []
          : [{ name: "Back to Membership", text: "", round: true, first: true }],
      );
  });
});
