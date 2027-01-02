/**
 * What the extension says on a page and on its button, from the review of 1 January 2027 (#771
 * to #781): the card that is there at once, a failure in words that stays, the keyboard, a
 * highlight from the menu, and who may touch the connection.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { BrowserContext, Page } from "playwright";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { clickSave, drawnHighlights, launch, type Session } from "./browser.ts";

const AXE = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");

let session: Session;
let context: BrowserContext;

beforeAll(async () => {
  // Without the script on every page: each act has to put it there itself, as in the store build.
  session = await launch({ everySite: false, apiSite: true });
  context = session.context;
  session.api.addCollection("Reading group");
  session.api.addCollection("Work");
});
afterAll(async () => {
  await session?.close();
});
beforeEach(() => {
  Object.assign(session.api, {
    down: false,
    broken: null,
    requireSession: false,
    saveMs: 0,
    collectionsMs: 0,
  });
});

const ui = (page: Page) => page.locator("library-extension-ui");
const CHART = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20"/></svg>`;
const PASSAGE = "each stage can be retried on its own";

let pages = 0;
/** A page of its own for each test, on the one site this build may script. */
async function open(): Promise<Page> {
  const path = `/static/page-${++pages}.html`;
  session.api.files.set("/static/chart.svg", { type: "image/svg+xml", body: CHART });
  session.api.files.set(path, {
    type: "text/html; charset=utf-8",
    body: `<!doctype html><html lang="en"><head><title>Page ${pages}</title></head><body><article><h1>Queues</h1>
<p id="p">Every saved page passes through a queue of stages, and each stage can be retried on its own.</p>
<p>The snapshot is kept, so extraction can run again later with a better extractor than today.</p>
<p><a href="#p" id="link">A link of the page</a></p>
<img src="/static/chart.svg" alt="Depth"></article></body></html>`,
  });
  const page = await context.newPage();
  await page.goto(`${session.api.url}${path}`);
  return page;
}

/** Calls one of the service worker's acts on a page's tab, as Chrome would. */
const act = (
  page: Page,
  name: "pressed" | "highlightSelection" | "captureImage",
  ...more: string[]
) =>
  session.worker.evaluate(
    async ({ url, name, more }) => {
      const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === url);
      const library = (globalThis as unknown as { library: Record<string, CallableFunction> })
        .library;
      return library[name]?.(tab, ...more);
    },
    { url: page.url(), name, more },
  );
const capture = (page: Page) => act(page, "captureImage", `${session.api.url}/static/chart.svg`);

/** The toolbar button as the page's tab shows it. */
const button = (page: Page) =>
  session.worker.evaluate(async (url) => {
    const tabId = (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id as number;
    return {
      title: await chrome.action.getTitle({ tabId }),
      badge: await chrome.action.getBadgeText({ tabId }),
      color: (await chrome.action.getBadgeBackgroundColor({ tabId })).slice(0, 3),
    };
  }, page.url());
const BLUE = [47, 90, 224];
const RED = [196, 39, 31];

const select = (page: Page) =>
  page.evaluate((passage) => {
    const text = document.getElementById("p")?.firstChild as Text;
    const start = text.data.indexOf(passage);
    document.getSelection()?.setBaseAndExtent(text, start, text, start + passage.length);
  }, PASSAGE);

async function violations(page: Page): Promise<string[]> {
  await page.evaluate(AXE);
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run(...a: unknown[]): Promise<unknown> } }).axe;
    const result = (await axe.run("library-extension-ui")) as {
      violations: { id: string; nodes: { html: string }[] }[];
      passes: unknown[];
    };
    if (result.passes.length === 0) return ["axe looked at nothing"];
    return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(" ")}`);
  });
}

/** What no member should read: a status number, the browser's or a schema's words (#772). */
const MACHINE = /\b[45]\d\d\b|fetch|invalid|undefined|expected|JSON|Error/i;

describe("a failure (#771, #772, #773)", () => {
  it("is a sentence for a save, a capture and a highlight, and stays until it is closed", async () => {
    const page = await open();
    const message = ui(page).locator(".message");
    session.api.down = true;
    expect(await clickSave(session, page)).toBeNull();
    const gone = "Ink\u00a0&\u00a0Wit could not be reached. Check your connection.";
    await expect
      .poll(() => message.locator("[role=alert]").textContent())
      .toBe(`Not saved. ${gone}`);
    expect(await button(page)).toMatchObject({ badge: "!", color: RED });
    expect(await violations(page)).toEqual([]);
    // Longer than a message that leaves by itself.
    await page.waitForTimeout(6500);
    expect(await message.isVisible()).toBe(true);
    await page.keyboard.press("Escape");
    await expect.poll(() => message.count()).toBe(0);

    expect(await capture(page)).toBe(false);
    await expect.poll(() => message.textContent()).toContain(`Not captured. ${gone}`);
    await message.getByRole("button", { name: "Close" }).click();
    await expect.poll(() => message.count()).toBe(0);

    session.api.down = false;
    await clickSave(session, page);
    await select(page);
    session.api.down = true;
    expect(await act(page, "highlightSelection")).toBe(false);
    await expect.poll(() => message.textContent()).toContain(`Not highlighted. ${gone}`);
    await page.close();
  });

  it("never shows a status, a proxy's page or what an answer failed on", async () => {
    const page = await open();
    const alert = ui(page).locator(".message [role=alert]");
    for (const broken of [
      { status: 502, body: "<h1>502 Bad Gateway</h1>" },
      { status: 200, body: "<h1>Welcome to the hotel's network</h1>" },
      { status: 200, body: JSON.stringify({ unexpected: true }) },
      { status: 400, body: JSON.stringify({ error: "invalid request" }) },
    ]) {
      session.api.broken = broken;
      expect(await clickSave(session, page)).toBeNull();
      await expect.poll(() => alert.textContent()).toMatch(/^Not saved\. .+\.$/);
      expect(await alert.textContent()).not.toMatch(MACHINE);
    }
    // The API's own sentence is passed on as it is.
    const moving = "Your library is being moved. Try again in a moment.";
    session.api.broken = { status: 503, body: JSON.stringify({ error: moving }) };
    await clickSave(session, page);
    await expect.poll(() => alert.textContent()).toBe(`Not saved. ${moving}`);
    await page.close();
  });

  it("offers to connect when an image is captured without a connection, and waits", async () => {
    const page = await open();
    session.api.requireSession = true;
    expect(await capture(page)).toBe(false);
    const message = ui(page).locator(".message");
    await expect
      .poll(() => message.textContent())
      .toContain("Connect the extension to Ink\u00a0&\u00a0Wit to capture.");
    expect(await violations(page)).toEqual([]);
    await page.waitForTimeout(6500);
    // The button again goes to what can be pressed, and leaving it gives the page its focus back.
    await page.locator("#link").focus();
    await act(page, "pressed");
    await page.keyboard.press("Tab");
    await expect
      .poll(() =>
        message.getByRole("button", { name: "Connect" }).evaluate((b) => b.matches(":focus")),
      )
      .toBe(true);
    await page.keyboard.press("Escape");
    await expect.poll(() => message.count()).toBe(0);
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("link");
    await page.close();
  });
});

describe("the save card (#774, #778, #779)", () => {
  it("is there at once, and its Collections arrive without moving what is above them", async () => {
    const page = await open();
    session.api.saveMs = 5000;
    session.api.collectionsMs = 1500;
    const started = Date.now();
    const saving = clickSave(session, page);
    await ui(page).locator(".working").waitFor();
    // It waits for no answer: the save's comes after five seconds. That is 300 ms on a computer that
    // runs nothing else, and a busy runner once took over a second (#1222).
    expect(Date.now() - started).toBeLessThan(3000);
    expect(await ui(page).locator(".working").textContent()).toBe("Saving…");
    expect(await button(page)).toMatchObject({ badge: "…", color: BLUE });
    await saving;
    const card = ui(page).locator(".confirmation");
    await card.waitFor();
    expect(await card.locator(".collections").count()).toBe(0);
    const places = () =>
      card.evaluate((node) =>
        [".title", ".where", "textarea", ".status"].map(
          (part) => node.querySelector(part)?.getBoundingClientRect().top,
        ),
      );
    const before = await places();
    await card.locator(".collections").waitFor();
    expect(await places()).toEqual(before);
    await page.close();
  });

  it("files a page and keeps a note from the keyboard alone, and Escape closes it", async () => {
    const page = await open();
    await page.locator("#link").focus();
    const itemId = (await clickSave(session, page)) as string;
    const card = ui(page).locator(".confirmation");
    await card.locator(".collections").waitFor();
    await act(page, "pressed");
    // The button again did not save again.
    expect(
      session.api
        .extensionRequests("POST", /^\/items$/)
        .filter((r) => (r.body as { url: string }).url === page.url()),
    ).toHaveLength(1);
    expect(await card.evaluate((node) => node.matches(":focus"))).toBe(true);

    /** Tabs on until the focused control's name or text is this one. */
    const tabTo = async (name: string) => {
      for (let i = 0; i < 15; i++) {
        await page.keyboard.press("Tab");
        const at = await page.evaluate(() => {
          const active = document.querySelector("library-extension-ui")?.shadowRoot?.activeElement;
          return active?.getAttribute("aria-label") ?? active?.textContent;
        });
        if (at === name) return;
      }
      throw new Error(`${name} is not reached with Tab`);
    };
    await tabTo("Reference");
    await page.keyboard.press("Enter");
    await tabTo("Note");
    await page.keyboard.type("For the essay.");
    await tabTo("Work");
    await page.keyboard.press("Space");
    // It stays while it holds the focus.
    await page.waitForTimeout(6000);
    expect(await card.isVisible()).toBe(true);
    await page.keyboard.press("Escape");
    await expect.poll(() => card.count()).toBe(0);
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("link");

    const work = session.api.collections.find((c) => c.name === "Work")?.id;
    await expect.poll(() => session.api.memberships.get(itemId)).toEqual([work]);
    expect(session.api.notes.filter((n) => n.targetId === itemId).map((n) => n.body)).toEqual([
      "For the essay.",
    ]);
    expect(session.api.items.get(itemId)?.shelf).toBe("reference");
    await page.close();
  });

  it("is heard as one line, and axe finds nothing on it in any state", async () => {
    const page = await open();
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      session.api.saveMs = 800;
      const saving = clickSave(session, page);
      await ui(page).locator(".working").waitFor();
      expect(await violations(page)).toEqual([]);
      await saving;
      const card = ui(page).locator(".confirmation");
      await card.locator(".collections").waitFor();
      expect(await violations(page)).toEqual([]);
      await page.keyboard.press("Escape");
      await expect.poll(() => card.count()).toBe(0);
    }
    const another = await open();
    await clickSave(session, another);
    const said = ui(another).locator(".said");
    await expect.poll(() => said.textContent()).toBe("Saved to Reading");
    // The card is in no live region: only its one line for changes is one, and it is empty.
    const live = await ui(another)
      .locator("[role=status], [role=alert], [aria-live]")
      .allTextContents();
    expect(live.filter(Boolean)).toEqual(["Saved to Reading"]);
    await page.close();
    await another.close();
  });

  it("says when a page was kept already, and moves only a new one", async () => {
    const page = await open();
    const itemId = (await clickSave(session, page)) as string;
    const card = ui(page).locator(".confirmation");
    const title = card.locator(".title .words");
    await expect.poll(() => title.textContent()).toBe("Saved to Reading");
    expect(await button(page)).toMatchObject({
      title: "Saved to Ink & Wit",
      badge: "✓",
      color: BLUE,
    });
    await card.getByRole("button", { name: "Reference" }).click();
    await expect.poll(() => title.textContent()).toBe("Saved to Reference");
    await expect.poll(() => card.locator(".status").textContent()).toBe("Moved to Reference.");
    expect(
      session.api.extensionRequests("PUT", new RegExp(`^/items/${itemId}/shelf$`)),
    ).toHaveLength(1);

    await clickSave(session, page);
    await expect.poll(() => title.textContent()).toBe("Already in your library");
    expect(await card.locator(".line").textContent()).toBe("It is in Reference.");
    expect(await card.locator("button.shelf").count()).toBe(0);
    expect((await button(page)).title).toBe("Already in your library");
    await page.close();
  });

  it("knows a page that was kept from another device a moment ago (#779)", async () => {
    const page = await open();
    const url = page.url();
    session.api.items.set("elsewhere", {
      id: "elsewhere",
      type: "article",
      url,
      shelf: "stacks",
      html: undefined,
      title: "Kept elsewhere",
      blocks: [],
      extractor: { name: "none", version: "0" },
    });
    expect(await clickSave(session, page)).toBe("elsewhere");
    const card = ui(page).locator(".confirmation");
    await expect
      .poll(() => card.locator(".title .words").textContent())
      .toBe("Already in your library");
    expect(await card.locator(".line").textContent()).toBe("It is in the Archive.");
    await page.close();
  });

  it("is shown for a save whose page finds no room in the extension's storage (#781)", async () => {
    const page = await open();
    await session.worker.evaluate(() => {
      const scope = globalThis as unknown as { realSet: typeof chrome.storage.local.set };
      scope.realSet = chrome.storage.local.set.bind(chrome.storage.local);
      chrome.storage.local.set = (() =>
        Promise.reject(new Error("QUOTA_BYTES quota exceeded"))) as never;
    });
    try {
      expect(await clickSave(session, page)).toBeTruthy();
      await ui(page).locator(".confirmation").waitFor();
      expect((await button(page)).badge).toBe("✓");
    } finally {
      await session.worker.evaluate(() => {
        chrome.storage.local.set = (
          globalThis as unknown as { realSet: typeof chrome.storage.local.set }
        ).realSet;
      });
    }
    await page.close();
  });
});

describe("the button on a page that cannot be saved (#777)", () => {
  it("says so for a moment", async () => {
    const page = await context.newPage();
    await page.goto("chrome://version");
    // Chrome tells the extension no address of such a page, so the tab is the one in front.
    const sign = (press: boolean) =>
      session.worker.evaluate(async (press) => {
        const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        const { library } = globalThis as unknown as { library: Record<string, CallableFunction> };
        if (press) await library.pressed?.(tab);
        const tabId = tab?.id as number;
        return {
          title: await chrome.action.getTitle({ tabId }),
          badge: await chrome.action.getBadgeText({ tabId }),
          color: (await chrome.action.getBadgeBackgroundColor({ tabId })).slice(0, 3),
        };
      }, press);
    await page.bringToFront();
    expect(await sign(true)).toEqual({
      title: "This page cannot be saved.",
      badge: "!",
      color: RED,
    });
    await expect.poll(async () => (await sign(false)).badge, { timeout: 8000 }).toBe("");
    await page.close();
  });
});

describe("highlighting from the menu and the keyboard (#775)", () => {
  it("highlights on a page saved earlier with no click on the button, and keeps a note on it", async () => {
    const page = await open();
    const itemId = (await clickSave(session, page)) as string;
    // Opened again: the page has none of the extension in it.
    await page.reload();
    expect(await ui(page).count()).toBe(0);
    const saves = session.api.extensionRequests("POST", /^\/items$/).length;
    await select(page);
    expect(await act(page, "highlightSelection")).toBe(true);
    await expect.poll(() => drawnHighlights(page)).toEqual([PASSAGE]);
    expect(session.api.extensionRequests("POST", /^\/items$/)).toHaveLength(saves);
    const made = session.api.highlights.find((h) => h.itemId === itemId);
    expect(made?.quote).toBe(PASSAGE);

    const card = ui(page).locator(".confirmation");
    expect(await card.locator(".title .words").textContent()).toBe("Highlighted");
    expect(await violations(page)).toEqual([]);
    await card.locator("textarea").fill("The point of the queue.");
    await card.getByRole("button", { name: "Close" }).click();
    await expect
      .poll(() => session.api.notes.filter((n) => n.targetId === made?.id).map((n) => n.body))
      .toEqual(["The point of the queue."]);
    await page.close();
  });

  it("saves a new page first and waits until it is read", async () => {
    const page = await open();
    session.api.highlightsBusy = 1;
    await select(page);
    expect(await act(page, "highlightSelection")).toBe(true);
    await expect.poll(() => drawnHighlights(page)).toEqual([PASSAGE]);
    expect([...session.api.items.values()].some((item) => item.url === page.url())).toBe(true);
    await page.close();
  });

  it("asks for a selection when there is none, and is in the menu and among the keys", async () => {
    const page = await open();
    expect(await act(page, "highlightSelection")).toBe(false);
    await expect
      .poll(() => ui(page).locator(".message").textContent())
      .toContain("Select a passage of the page first.");
    const there = await session.worker.evaluate(async () => ({
      // Changing an entry that is not there fails.
      menu: await chrome.contextMenus.update("library-highlight", {}).then(
        () => true,
        () => false,
      ),
      keys: (await chrome.commands.getAll()).map((command) => command.name),
    }));
    expect(there).toEqual({ menu: true, keys: ["_execute_action", "highlight-selection"] });
    await page.close();
  });
});

describe("who may touch the connection (#776)", () => {
  it("is refused to a script in a page, and given to the Connect page", async () => {
    const page = await open();
    await session.worker.evaluate(() =>
      chrome.storage.local.set({ session: { token: "kept", expiresAt: Date.now() + 60_000 } }),
    );
    const messages = [
      { type: "disconnect" },
      { type: "redeem", code: "x".repeat(40) },
      { type: "connection" },
      { type: "save-waiting" },
    ];
    // As the content script sends: from the extension's own world inside a web page.
    const answers = await session.worker.evaluate(
      async ({ url, messages }) => {
        const tabId = (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id as number;
        const [result] = await chrome.scripting.executeScript({
          target: { tabId },
          func: (all: unknown[]) => Promise.all(all.map((m) => chrome.runtime.sendMessage(m))),
          args: [messages],
        });
        return result?.result;
      },
      { url: page.url(), messages },
    );
    expect(answers).toEqual(messages.map(() => ({ ok: false, error: "That could not be done." })));
    const kept = () =>
      session.worker.evaluate(async () => (await chrome.storage.local.get("session")).session);
    expect(await kept()).toMatchObject({ token: "kept" });

    const id = new URL(session.worker.url()).host;
    const connect = await context.newPage();
    await connect.goto(`chrome-extension://${id}/connect.html`);
    const fromPage = (message: unknown) =>
      connect.evaluate((m) => chrome.runtime.sendMessage(m), message);
    expect(await fromPage({ type: "connection" })).toMatchObject({
      ok: true,
      value: { connected: true, name: "Ada" },
    });
    expect(await fromPage({ type: "save-waiting" })).toEqual({ ok: true, value: false });
    // Taken, and answered by the API: this is no code of its.
    expect(await fromPage({ type: "redeem", code: "no-such-code" })).toMatchObject({
      ok: false,
      error: "This code is not valid.",
    });
    expect(await fromPage({ type: "disconnect" })).toMatchObject({ ok: true });
    expect(await kept()).toBeUndefined();
    await connect.close();
    await page.close();
  });
});

describe("the list of saved pages (#781)", () => {
  it("holds no address, and 20,000 pages in under 2 MB", async () => {
    const page = await open();
    const itemId = (await clickSave(session, page)) as string;
    const index = () =>
      session.worker.evaluate(
        async () =>
          (await chrome.storage.local.get("pageIndex")).pageIndex as {
            pages: Record<string, string>;
          },
      );
    await expect.poll(async () => Object.values((await index()).pages)).toContain(itemId);
    const kept = JSON.stringify(await index());
    expect(kept).not.toContain("static");
    expect(kept).not.toContain("127.0.0.1");

    // A library of 20,000 pages, read from the API's change log as for a new connection.
    for (let n = 0; n < 20_000; n++) {
      const id = crypto.randomUUID();
      session.api.items.set(id, {
        id,
        type: "article",
        url: `https://example.com/2026/a-page-with-a-name-of-some-length-${n}`,
        shelf: "reading",
        html: undefined,
        title: null,
        blocks: [],
        extractor: { name: "none", version: "0" },
      });
    }
    await session.worker.evaluate(() => chrome.storage.local.remove("pageIndex"));
    await clickSave(session, page);
    await expect
      .poll(async () => Object.keys((await index())?.pages ?? {}).length, { timeout: 30_000 })
      .toBeGreaterThanOrEqual(20_000);
    const bytes = await session.worker.evaluate(() =>
      chrome.storage.local.getBytesInUse("pageIndex"),
    );
    expect(bytes).toBeLessThan(2_000_000);
    await page.close();
  });
});
