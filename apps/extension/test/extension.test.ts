/**
 * Milestone 4 acceptance tests for the Chrome extension, in headless Chromium.
 */
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  clickSave,
  configuredExtensionOrigin,
  drawnHighlights,
  extractorFixture,
  fixture,
  launch,
  type Session,
  serve,
  squash,
} from "./browser.ts";

let session: Session;

beforeAll(async () => {
  session = await launch();
  session.api.addCollection("Reading group");
  session.api.addCollection("Work");
});

afterAll(async () => {
  await session?.close();
});

const ui = (page: Page) => page.locator("library-extension-ui");

describe("saving", () => {
  const STORY = "https://news.paywall.test/2026/12/quiet-economics";

  it("saves the rendered page, including a signed-in paywalled page, with one click", async () => {
    await serve(session.context, STORY, async (cookie) =>
      cookie.includes("member=1")
        ? fixture("paywall-member.html")
        : fixture("paywall-visitor.html"),
    );
    // Without the member's cookie, which is what a server fetch would see, the story is not there.
    const page = await session.context.newPage();
    await page.goto(STORY);
    expect(await page.locator("body").textContent()).toContain("Subscribe to continue reading.");

    await session.context.addCookies([
      { name: "member", value: "1", domain: "news.paywall.test", path: "/", secure: true },
    ]);
    await page.goto(STORY);
    await page.locator('#story[data-rendered="true"]').waitFor();

    const itemId = await clickSave(session, page);
    expect(itemId).toBeTruthy();
    const [save] = session.api.extensionRequests("POST", /^\/items$/);
    const body = save?.body as { url: string; html: string };
    expect(body.url).toBe(STORY);
    expect(body.html).toContain("The members-only paragraph: a city that spends one euro");
    expect(body.html).not.toContain("Subscribe to continue reading.");
    // The extension's requests carry the origin the API is configured to accept.
    expect(save?.origin).toBe(await configuredExtensionOrigin());
    // The extension's own interface is not part of the capture.
    expect(body.html).not.toContain("library-extension-ui");
    // What the API extracts from the capture is the member's story.
    const item = session.api.items.get(itemId as string);
    expect(item?.type).toBe("article");
    expect(JSON.stringify(item?.blocks)).toContain("Deferred maintenance compounds like debt.");
    await page.close();
  });

  it("offers the Collections the API suggests first, marked but not chosen", async () => {
    const url = "https://blog.example.test/posts/suggested";
    await serve(session.context, url, await fixture("article-v1.html"));
    const work = session.api.collections.find((c) => c.name === "Work");
    session.api.suggested = [work?.id as string];
    try {
      const page = await session.context.newPage();
      await page.goto(url);
      const itemId = await clickSave(session, page);
      const card = ui(page).locator(".confirmation");
      await expect.poll(() => card.isVisible()).toBe(true);
      const chips = card.locator("button.chip");
      // Said in words, not with a dashed line: a dash means something is not here (decision 793).
      await expect
        .poll(() => chips.allTextContents())
        .toEqual(["Work · suggested", "Reading group"]);
      expect(await chips.first().getAttribute("class")).toBe("chip suggested");
      expect(await chips.first().getAttribute("aria-pressed")).toBe("false");
      // Chosen, it is the member's own and no longer a suggestion.
      await chips.first().click();
      await expect.poll(() => chips.first().getAttribute("aria-pressed")).toBe("true");
      expect(await chips.first().textContent()).toBe("Work");
      const asked = session.api.requests.findLast(
        (r) => r.method === "GET" && r.path.startsWith("/collections?"),
      );
      expect(new URLSearchParams(asked?.path.split("?")[1]).get("for")).toBe(itemId);
      await page.close();
    } finally {
      session.api.suggested = [];
    }
  });

  it("confirms the save with Collection chips and a note field, then dismisses itself", async () => {
    const url = "https://blog.example.test/posts/confirmation";
    await serve(session.context, url, await fixture("article-v1.html"));
    const page = await session.context.newPage();
    await page.goto(url);
    const itemId = await clickSave(session, page);

    const card = ui(page).locator(".confirmation");
    await expect.poll(() => card.isVisible()).toBe(true);
    // The name stays on one line (docs/brand.md): its spaces do not break.
    await expect.poll(() => card.textContent()).toContain("Saved to Reading");
    const chips = card.locator("button.chip");
    await expect.poll(() => chips.allTextContents()).toEqual(["Reading group", "Work"]);
    // Few Collections: the field names a new one, and nothing on the card is dashed.
    const field = card.locator("input.collection");
    expect(await field.getAttribute("placeholder")).toBe("New Collection");
    expect(
      await card.evaluate((node) =>
        Array.from(node.querySelectorAll("button, input, textarea"))
          .filter((control) => getComputedStyle(control).borderTopStyle === "dashed")
          .map((control) => control.className),
      ),
    ).toEqual([]);
    expect(
      await card.getByRole("link", { name: "Open in Ink & Wit" }).getAttribute("href"),
    ).toMatch(new RegExp(`/items/${itemId}$`));

    // The page's own script cannot drive the card: synthetic clicks and key presses do nothing
    // (#247). The test build's shadow root is open only so this script can reach it.
    const before = session.api.requests.length;
    await page.evaluate(() => {
      const root = document.querySelector("library-extension-ui")?.shadowRoot;
      const chip = root?.querySelector("button.chip") as HTMLButtonElement;
      chip.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
      chip.click();
      const field = root?.querySelector("input.collection") as HTMLInputElement;
      field.value = "Injected";
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      const note = root?.querySelector("textarea") as HTMLTextAreaElement;
      note.value = "Injected note";
      note.dispatchEvent(new FocusEvent("blur"));
    });
    await page.waitForTimeout(500);
    expect(session.api.requests.slice(before).filter((r) => r.method !== "GET")).toEqual([]);
    expect(session.api.collections.some((c) => c.name === "Injected")).toBe(false);
    await field.fill("");
    await card.locator("textarea").fill("");

    // Picking a chip, making a new Collection and writing a note keep the card open.
    await chips.filter({ hasText: "Work" }).click();
    await expect
      .poll(() => chips.filter({ hasText: "Work" }).getAttribute("aria-pressed"))
      .toBe("true");
    // What is chosen is filled with the ink, as in the web app (decision 794), not with pink.
    expect(
      await chips
        .filter({ hasText: "Work" })
        .evaluate((chip) => getComputedStyle(chip).backgroundColor),
    ).toBe("rgb(47, 90, 224)");
    // Typing a new name moves no chip, and the card says what Enter will make.
    await field.fill("Bridges");
    expect(await chips.allTextContents()).toEqual(["Reading group", "Work"]);
    expect(await card.locator("button.new").textContent()).toBe("New Collection “Bridges”");
    await field.press("Enter");
    await expect.poll(() => chips.allTextContents()).toEqual(["Reading group", "Work", "Bridges"]);
    expect(await card.locator("button.new").isVisible()).toBe(false);
    await card.locator("textarea").fill("Read with the maintenance story.");
    await page.waitForTimeout(5500); // longer than the dismissal delay
    expect(await card.isVisible()).toBe(true);

    // Leaving it saves the note and lets it go.
    await page.mouse.move(5, 700);
    await page.locator("h1").click();
    await expect.poll(() => card.count(), { timeout: 8000 }).toBe(0);

    const bridges = session.api.collections.find((c) => c.name === "Bridges");
    const work = session.api.collections.find((c) => c.name === "Work");
    expect(session.api.memberships.get(itemId as string)?.sort()).toEqual(
      [bridges?.id, work?.id].sort(),
    );
    expect(session.api.notes.map((note) => [note.targetId, note.body])).toContainEqual([
      itemId,
      "Read with the maintenance story.",
    ]);
    await page.close();
  });

  it("delivers each command once, and a second note edits the first (#268)", async () => {
    const url = "https://blog.example.test/posts/once";
    await serve(session.context, url, await fixture("article-v1.html"));
    const page = await session.context.newPage();
    await page.goto(url);
    // The page already has the content script: nothing is injected again, so nothing is shown twice.
    await session.worker.evaluate(() => {
      const scope = globalThis as unknown as { injections: number };
      scope.injections = 0;
      const original = chrome.scripting.executeScript.bind(chrome.scripting);
      chrome.scripting.executeScript = ((...args: Parameters<typeof original>) => {
        scope.injections++;
        return original(...args);
      }) as typeof chrome.scripting.executeScript;
    });
    const itemId = await clickSave(session, page);
    const card = ui(page).locator(".confirmation");
    await expect.poll(() => card.isVisible()).toBe(true);
    expect(
      await session.worker.evaluate(
        () => (globalThis as unknown as { injections: number }).injections,
      ),
    ).toBe(0);

    const notes = session.api.notes.length;
    await card.locator("textarea").fill("First thought.");
    await card.locator("textarea").blur();
    await expect.poll(() => session.api.notes.length).toBe(notes + 1);
    await card.locator("textarea").fill("Second thought.");
    await card.locator("textarea").blur();
    await expect
      .poll(() => session.api.notes.filter((n) => n.targetId === itemId).map((n) => n.body))
      .toEqual(["Second thought."]);
    expect(session.api.extensionRequests("PATCH", /^\/notes\//)).toHaveLength(1);

    // A page saved again gets a new card, whose note is a new note: the first is left as it is.
    await clickSave(session, page);
    await card.locator("textarea").fill("Another day.");
    await card.locator("textarea").blur();
    await expect
      .poll(() => session.api.notes.filter((n) => n.targetId === itemId).map((n) => n.body))
      .toEqual(["Second thought.", "Another day."]);
    await page.close();
  });

  it("changes the note being added when it is edited before the first save answers (#268)", async () => {
    const url = "https://blog.example.test/posts/slow-note";
    await serve(session.context, url, await fixture("article-v1.html"));
    const page = await session.context.newPage();
    await page.goto(url);
    const itemId = await clickSave(session, page);
    const card = ui(page).locator(".confirmation");
    session.api.slowMs = 1500;
    try {
      await card.locator("textarea").fill("Slow first.");
      await card.locator("textarea").blur();
      await card.locator("textarea").fill("Slow second.");
      await card.locator("textarea").blur();
      await expect
        .poll(() => session.api.notes.filter((n) => n.targetId === itemId).map((n) => n.body), {
          timeout: 10_000,
        })
        .toEqual(["Slow second."]);
    } finally {
      session.api.slowMs = 0;
    }
    await page.close();
  });

  it("saves a note changed back to its first words while the second save is out (#268)", async () => {
    const url = "https://blog.example.test/posts/note-back";
    await serve(session.context, url, await fixture("article-v1.html"));
    const page = await session.context.newPage();
    await page.goto(url);
    const itemId = await clickSave(session, page);
    const card = ui(page).locator(".confirmation");
    const bodies = () => session.api.notes.filter((n) => n.targetId === itemId).map((n) => n.body);
    await card.locator("textarea").fill("First words.");
    await card.locator("textarea").blur();
    await expect.poll(bodies).toEqual(["First words."]);
    session.api.slowMs = 1500;
    try {
      await card.locator("textarea").fill("Second words.");
      await card.locator("textarea").blur();
      await card.locator("textarea").fill("First words.");
      await card.locator("textarea").blur();
      // Both edits are answered one after another, each 1.5 s late: the last word is the first.
      await expect.poll(bodies, { timeout: 10_000 }).toEqual(["Second words."]);
      await expect.poll(bodies, { timeout: 10_000 }).toEqual(["First words."]);
    } finally {
      session.api.slowMs = 0;
    }
    await page.close();
  });

  it("does not keep pages a pull read for an account whose session ended meanwhile (#268)", async () => {
    session.api.slowMs = 1500;
    try {
      const stored = await session.worker.evaluate(async () => {
        const library = (
          globalThis as unknown as {
            library: { sync(): Promise<unknown>; forgetSession(): Promise<void> };
          }
        ).library;
        await chrome.storage.local.remove("pageIndex");
        const pulling = library.sync();
        await new Promise((resolve) => setTimeout(resolve, 300));
        const session = (await chrome.storage.local.get("session")).session;
        await library.forgetSession();
        if (session) await chrome.storage.local.set({ session });
        await pulling;
        const left = (await chrome.storage.local.get("pageIndex")).pageIndex ?? null;
        // A sync asked for after the session ended starts its own pull, not the old one's.
        const fresh = library.sync();
        const joined = fresh === pulling;
        await fresh;
        const after = (await chrome.storage.local.get("pageIndex")).pageIndex ?? null;
        return { left, joined, after: after !== null };
      });
      expect(stored).toEqual({ left: null, joined: false, after: true });
    } finally {
      session.api.slowMs = 0;
    }
  });

  it("sends one save for two quick clicks on the same page (#340)", async () => {
    const url = "https://blog.example.test/posts/clicked-twice";
    await serve(session.context, url, await fixture("article-v1.html"));
    const page = await session.context.newPage();
    await page.goto(url);
    const saves = session.api.extensionRequests("POST", /^\/items$/).length;
    const ids = await session.worker.evaluate(async (address) => {
      const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === address);
      const library = (
        globalThis as unknown as { library: { saveTab(tab: unknown): Promise<string | null> } }
      ).library;
      return Promise.all([library.saveTab(tab), library.saveTab(tab)]);
    }, url);
    expect(ids[0]).toBeTruthy();
    expect(ids[1]).toBe(ids[0]);
    expect(session.api.extensionRequests("POST", /^\/items$/)).toHaveLength(saves + 1);
    await page.close();
  });

  it("saving a saved page again keeps its item and starts from its Collections (#266)", async () => {
    const url = "https://blog.example.test/posts/saved-twice";
    await serve(session.context, url, await fixture("article-v1.html"));
    const page = await session.context.newPage();
    await page.goto(url);
    const first = await clickSave(session, page);
    const work = session.api.collections.find((c) => c.name === "Work");
    session.api.memberships.set(first as string, [work?.id as string]);
    await page.reload();
    const again = await clickSave(session, page);
    expect(again).toBe(first);
    const chip = ui(page).locator(".confirmation button.chip").filter({ hasText: "Work" });
    await expect.poll(() => chip.getAttribute("aria-pressed")).toBe("true");
    await page.close();
  });

  it("finds a Collection by its name once there are more than eight (#392)", async () => {
    const url = "https://blog.example.test/posts/many-collections";
    await serve(session.context, url, await fixture("article-v1.html"));
    const before = session.api.collections.length;
    const names = [
      "Agent design",
      "Agent memory",
      "Bridges and tunnels",
      "Calm software",
      "Home renovation",
      "Maintenance",
      "Queues",
      "Rust",
      "Typography",
    ];
    const added = names.map((name) => session.api.addCollection(name));
    const queues = added.find((c) => c.name === "Queues");
    const rust = added.find((c) => c.name === "Rust");
    session.api.suggested = [queues?.id as string];
    try {
      const page = await session.context.newPage();
      await page.goto(url);
      const first = (await clickSave(session, page)) as string;
      // The page is saved again, already in Rust.
      session.api.memberships.set(first, [rust?.id as string]);
      await page.reload();
      await clickSave(session, page);
      const total = session.api.collections.length;
      const card = ui(page).locator(".confirmation");
      const chips = card.locator("button.chip");
      const shown = () => chips.allTextContents();
      const count = card.locator(".count");
      const field = card.locator("input.collection");

      // The suggested one, the three used most recently (the API lists those first) and the
      // page's own are chips; the rest are counted, not drawn.
      const recent = session.api.collections.slice(0, 3).map((c) => c.name);
      await expect.poll(shown).toEqual(["Queues · suggested", ...recent, "Rust"]);
      expect(await chips.last().getAttribute("aria-pressed")).toBe("true");
      expect(await count.textContent()).toBe(`${total - 5} more. Type a name to find one.`);
      expect(await field.getAttribute("placeholder")).toBe("Find or name a Collection");

      // The field finds the rest by name, and a press on a match puts the page into it.
      await field.pressSequentially("agent");
      await expect.poll(shown).toEqual(["Agent design", "Agent memory"]);
      expect(await count.textContent()).toBe("");
      expect(await card.locator("button.new").textContent()).toBe("New Collection “agent”");
      await chips.filter({ hasText: "Agent memory" }).click();
      await expect
        .poll(() => chips.filter({ hasText: "Agent memory" }).getAttribute("aria-pressed"))
        .toBe("true");

      // Esc empties the field first, and what was pressed keeps its chip.
      await field.press("Escape");
      expect(await field.inputValue()).toBe("");
      expect(await card.isVisible()).toBe(true);
      await expect.poll(shown).toEqual(["Queues · suggested", ...recent, "Agent memory", "Rust"]);

      // Enter with a Collection's exact name, in any case, takes that one and makes no other.
      await field.pressSequentially("typography");
      expect(await card.locator("button.new").isVisible()).toBe(false);
      await field.press("Enter");
      await expect
        .poll(shown)
        .toEqual(["Queues · suggested", ...recent, "Agent memory", "Rust", "Typography"]);
      expect(session.api.collections.length).toBe(total);

      // A name no Collection has is said. One that could not be saved is back in the field,
      // and the button makes it at the next press.
      await field.pressSequentially("Zettelkasten");
      expect(await count.textContent()).toBe("No Collection has that name yet.");
      session.api.refuseCollections = true;
      await card.locator("button.new").click();
      await expect.poll(() => card.locator(".status").textContent()).toContain("Not saved.");
      expect(await field.inputValue()).toBe("Zettelkasten");
      session.api.refuseCollections = false;
      await card.locator("button.new").click();
      await expect
        .poll(shown)
        .toEqual([
          "Queues · suggested",
          ...recent,
          "Agent memory",
          "Rust",
          "Typography",
          "Zettelkasten",
        ]);
      const made = session.api.collections.find((c) => c.name === "Zettelkasten");
      const ids = ["Agent memory", "Rust", "Typography"].map(
        (name) => session.api.collections.find((c) => c.name === name)?.id,
      );
      await expect
        .poll(() => session.api.memberships.get(first)?.slice().sort())
        .toEqual([...ids, made?.id].sort());
      await page.close();
    } finally {
      session.api.suggested = [];
      session.api.refuseCollections = false;
      session.api.collections.splice(before);
    }
  });

  it("dismisses the confirmation on its own when it is not touched", async () => {
    const url = "https://blog.example.test/posts/untouched";
    await serve(session.context, url, await fixture("article-v1.html"));
    const page = await session.context.newPage();
    await page.goto(url);
    await page.mouse.move(5, 700);
    await clickSave(session, page);
    const card = ui(page).locator(".confirmation");
    await expect.poll(() => card.count()).toBe(1);
    await expect.poll(() => card.count(), { timeout: 8000 }).toBe(0);
    await page.close();
  });
});

describe("X threads", () => {
  const THREAD = "https://x.com/adalovelace/status/1900000000000000001";

  /**
   * The saved X page, made to behave like X: only the posts near the viewport are in the DOM, so
   * the extension has to scroll to read the whole thread.
   */
  async function virtualisedThread(): Promise<string> {
    const page = await extractorFixture("x/signed-in-thread.html");
    const script = `<script>
      const cells = [...document.querySelectorAll('[data-testid="cellInnerDiv"]')];
      const list = cells[0].parentElement;
      const HEIGHT = 600;
      list.style.position = "relative";
      list.style.height = cells.length * HEIGHT + 400 + "px";
      for (const cell of cells) cell.remove();
      let most = 0;
      function render() {
        const top = scrollY - 100, bottom = scrollY + innerHeight + 100;
        cells.forEach((cell, i) => {
          const visible = i * HEIGHT < bottom && (i + 1) * HEIGHT > top;
          if (visible && !cell.isConnected) {
            cell.style.cssText = "position:absolute;left:0;right:0;height:" + HEIGHT + "px;top:" + i * HEIGHT + "px";
            list.append(cell);
          } else if (!visible && cell.isConnected) cell.remove();
        });
        most = Math.max(most, document.querySelectorAll("article").length);
        document.documentElement.dataset.mostPosts = String(most);
      }
      addEventListener("scroll", render);
      render();
    </script>`;
    return page.replace("</body>", `${script}</body>`);
  }

  it("captures the whole thread when the owner had scrolled down to the replies (#269)", async () => {
    await serve(session.context, THREAD, await virtualisedThread());
    const page = await session.context.newPage();
    await page.goto(THREAD);
    await page.locator("article").first().waitFor();
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(400);
    const scrolled = await page.evaluate(() => window.scrollY);
    expect(scrolled).toBeGreaterThan(0);

    const itemId = await clickSave(session, page);
    const item = session.api.items.get(itemId as string);
    const captured = JSON.parse(
      /<script type="application\/json" id="library-x-thread">([\s\S]*?)<\/script>/.exec(
        item?.html ?? "",
      )?.[1] ?? "null",
    ) as { posts: { id: string }[] };
    expect(captured.posts.map((post) => post.id.slice(-2))).toEqual(["01", "02", "03", "04"]);
    await expect
      .poll(() => ui(page).locator(".confirmation").textContent())
      .toContain("Thread saved to Reading");
    // The page is left where the owner was reading.
    expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);
    await page.close();
  });

  it("captures the whole thread, quoted posts and media as one item", async () => {
    await serve(session.context, THREAD, await virtualisedThread());
    const page = await session.context.newPage();
    await page.goto(THREAD);
    await page.locator("article").first().waitFor();
    expect(await page.locator("article").count()).toBeLessThan(5);

    const itemId = await clickSave(session, page);
    const item = session.api.items.get(itemId as string);
    expect(item?.type).toBe("tweet");
    expect(item?.extractor.name).toBe("site-x");
    // The page never held every post at once: the thread was read while scrolling.
    expect(
      Number(await page.evaluate(() => document.documentElement.dataset.mostPosts)),
    ).toBeLessThan(5);

    const captured = JSON.parse(
      /<script type="application\/json" id="library-x-thread">([\s\S]*?)<\/script>/.exec(
        item?.html ?? "",
      )?.[1] ?? "null",
    ) as { posts: { id: string }[] };
    expect(captured.posts.map((post) => post.id.slice(-2))).toEqual(["01", "02", "03", "04"]);

    const content = JSON.stringify(item?.blocks);
    expect(content).toContain("First: it works.");
    expect(content).toContain("Ask before you delete it.");
    expect(content).toContain("we've always done it this way.");
    expect(content).toContain("https://pbs.twimg.com/media/DIAGRAM1");
    expect(content).toContain("https://pbs.twimg.com/media/QUOTEDIMG");
    expect(content).toContain("amplify_video_thumb");
    expect(content).not.toContain("test before you touch");
    await expect
      .poll(() => ui(page).locator(".confirmation").textContent())
      .toContain("Already in your library");
    await page.close();
  });
});

describe("YouTube", () => {
  it("creates a video item", async () => {
    const url = "https://www.youtube.com/watch?v=zyx98765432";
    await serve(
      session.context,
      url,
      await extractorFixture("youtube/watch-rendered-after-navigation.html"),
    );
    const page = await session.context.newPage();
    await page.goto(url);
    const itemId = await clickSave(session, page);
    const item = session.api.items.get(itemId as string);
    expect(item?.type).toBe("video");
    expect(item?.title).toBe("Designing Data-Intensive Applications, a review");
    await expect
      .poll(() => ui(page).locator(".confirmation").textContent())
      .toContain("Video saved");
    await page.close();
  });
});

describe("highlights on the live page", () => {
  const URL = "https://blog.example.test/posts/live";
  const READER_QUOTE = "appear where the passage was first read";
  const CHANGED_QUOTE = "a highlight made here cannot be found again";
  let itemId: string;
  let page: Page;

  const openReader = async () => {
    const reader = await session.context.newPage();
    await reader.goto(`${session.api.url}/reader?item=${itemId}`);
    await reader.locator('body[data-ready="true"]').waitFor();
    return reader;
  };

  beforeAll(async () => {
    await serve(session.context, URL, await fixture("article-v1.html"));
    page = await session.context.newPage();
    await page.goto(URL);
    itemId = (await clickSave(session, page)) as string;
  });

  it("shows highlights made in the reader on the live page", async () => {
    const reader = await openReader();
    await reader.evaluate(
      (quote) =>
        (
          window as never as { harness: { highlight(q: string): Promise<unknown> } }
        ).harness.highlight(quote),
      READER_QUOTE,
    );
    await reader.evaluate(
      (quote) =>
        (
          window as never as { harness: { highlight(q: string): Promise<unknown> } }
        ).harness.highlight(quote),
      CHANGED_QUOTE,
    );
    await reader.close();

    await page.reload();
    await expect.poll(() => drawnHighlights(page)).toEqual([READER_QUOTE, CHANGED_QUOTE]);
  });

  it("shows a highlight made on the live page in the reader", async () => {
    // Select from inside the second paragraph's emphasis to the end of the paragraph.
    await page.evaluate(() => {
      const em = document.querySelector("article em") as HTMLElement;
      const paragraph = em.parentElement as HTMLElement;
      const range = document.createRange();
      range.setStart(em.firstChild as Text, 0);
      range.setEnd(paragraph.lastChild as Text, (paragraph.lastChild as Text).length);
      const selection = document.getSelection() as Selection;
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    await ui(page).locator("button.highlight").click();
    await expect.poll(async () => (await drawnHighlights(page)).length).toBe(3);

    const created = session.api.highlights.at(-1);
    expect(created?.quote.startsWith("second paragraph has inline formatting")).toBe(true);
    expect(created?.quote.endsWith("crosses several elements before it ends.")).toBe(true);

    const reader = await openReader();
    const shown = await reader.evaluate(() =>
      (window as never as { harness: { shown(): Record<string, string> } }).harness.shown(),
    );
    expect(squash(shown[created?.id as string] ?? "")).toBe(squash(created?.quote ?? ""));
    await reader.close();
  });

  it("puts the Highlight button where the pointer let go, on none of the selected words (#392)", async () => {
    const size = page.viewportSize() as { width: number; height: number };
    // Narrow enough for the closing paragraph to run over several lines.
    await page.setViewportSize({ width: 340, height: 640 });
    const button = ui(page).locator("button.highlight");
    /** The closing paragraph's lines, and the selection and the button as they stand. */
    const measure = () =>
      page.evaluate(() => {
        const sized = (boxes: DOMRectList) =>
          Array.from(boxes)
            .filter((box) => box.width > 0 && box.height > 0)
            .map(({ top, bottom, left, right }) => ({ top, bottom, left, right }));
        const paragraph = Array.from(document.querySelectorAll("article p")).at(-1) as HTMLElement;
        const whole = document.createRange();
        whole.selectNodeContents(paragraph);
        const selection = document.getSelection() as Selection;
        const root = document.querySelector("library-extension-ui")?.shadowRoot as ShadowRoot;
        const drawn = root.querySelector("button.highlight")?.getBoundingClientRect();
        return {
          lines: sized(whole.getClientRects()),
          selected: selection.rangeCount ? sized(selection.getRangeAt(0).getClientRects()) : [],
          button: drawn
            ? { top: drawn.top, bottom: drawn.bottom, left: drawn.left, right: drawn.right }
            : null,
          window: { width: innerWidth, height: innerHeight },
        };
      });
    type Measured = Awaited<ReturnType<typeof measure>>;
    type Box = Measured["lines"][number];
    const middle = (box: Box) => (box.top + box.bottom) / 2;
    const centre = ({ button: at }: Measured) => at && (at.left + at.right) / 2;
    /** The pointer's place along a line of the selection: within what was selected of it. */
    const along = (line: Box, x: number) => Math.max(line.left, Math.min(x, line.right));
    const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 6 });
      await page.mouse.up();
      await button.waitFor();
      return measure();
    };
    const covered = ({ selected, button: at }: Measured) =>
      selected.filter(
        (line) =>
          at !== null &&
          line.left < at.right &&
          at.left < line.right &&
          line.top < at.bottom &&
          at.top < line.bottom,
      ).length;
    const clear = async () => {
      await page.evaluate(() => {
        document.getSelection()?.removeAllRanges();
        document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      });
      await expect.poll(() => button.count()).toBe(0);
    };
    try {
      const { lines } = await measure();
      expect(lines.length).toBeGreaterThan(1);
      const first = lines[0] as Box;
      const last = lines.at(-1) as Box;
      const start = { x: first.left + 120, y: middle(first) };
      const end = { x: last.right - 2, y: middle(last) };

      // Dragged forward: under the last line, at the pointer.
      const forward = await drag(start, end);
      expect((forward.button as Box).top - last.bottom).toBeCloseTo(8, 1);
      expect(centre(forward)).toBeCloseTo(along(forward.selected.at(-1) as Box, end.x), 0);
      expect(covered(forward)).toBe(0);
      await clear();

      // Dragged backward: over the first line, at the pointer.
      const back = await drag(end, start);
      expect(first.top - (back.button as Box).bottom).toBeCloseTo(8, 1);
      expect(centre(back)).toBeCloseTo(along(back.selected[0] as Box, start.x), 0);
      expect(covered(back)).toBe(0);
      await clear();

      // No room under the last line: over the first one, still on none of the selected words.
      await page.evaluate((bottom) => {
        // The article starts a window down, so there is room to scroll whatever its length.
        document.body.style.padding = "100vh 0 150vh";
        scrollBy(0, bottom + 4);
      }, last.bottom);
      const low = await measure();
      const lowFirst = low.lines[0] as Box;
      const lowLast = low.lines.at(-1) as Box;
      expect(low.window.height - lowLast.bottom).toBeLessThan(8);
      const foot = await drag(
        { x: lowFirst.left + 120, y: middle(lowFirst) },
        { x: lowLast.right - 2, y: middle(lowLast) },
      );
      // A drag at the window's foot may scroll the page a little: measured as it stands now.
      const footFirst = foot.lines[0] as Box;
      const footLast = foot.lines.at(-1) as Box;
      const height = (foot.button as Box).bottom - (foot.button as Box).top;
      expect(foot.window.height - footLast.bottom).toBeLessThan(height + 16);
      expect(footFirst.top - (foot.button as Box).bottom).toBeCloseTo(8, 1);
      expect(covered(foot)).toBe(0);
      expect((foot.button as Box).bottom).toBeLessThanOrEqual(foot.window.height);
      await clear();
    } finally {
      await page.evaluate(() => {
        document.body.style.padding = "";
        scrollTo(0, 0);
      });
      await page.setViewportSize(size);
    }
  });

  it("lists highlights that can no longer be found when the page has changed", async () => {
    await session.context.unroute(URL);
    await serve(session.context, URL, await fixture("article-v2.html"));
    await page.reload();
    await expect.poll(async () => (await drawnHighlights(page)).length).toBe(2);
    const lost = ui(page).locator(".lost");
    await expect.poll(() => lost.isVisible()).toBe(true);
    expect(await lost.textContent()).toContain("1 highlight is no longer on this page");
    expect(await lost.locator("blockquote").allTextContents()).toEqual([CHANGED_QUOTE]);
    // Nothing is lost: the highlight is still in the library.
    expect(session.api.highlights.map((h) => h.quote)).toContain(CHANGED_QUOTE);

    // A single-page app moving to another address takes this page's highlights with it (#269).
    await page.evaluate(() => {
      history.pushState({}, "", "/posts/another-article");
      const article = document.querySelector("article");
      if (article) article.innerHTML = "<h1>Another article</h1><p>Nothing saved here yet.</p>";
    });
    await expect.poll(() => lost.isVisible()).toBe(false);
    await expect.poll(async () => (await drawnHighlights(page)).length).toBe(0);
    await page.close();
  });
});

describe("capturing an image on a live page (milestone 14)", () => {
  const CHART = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="#1f3fb0"/></svg>`;

  /** Runs the context menu's "Capture image to Ink & Wit" on an image of the page. */
  function captureImage(page: Page, src: string): Promise<boolean> {
    return session.worker.evaluate(
      async ({ url, src }) => {
        const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === url);
        const library = (
          globalThis as unknown as {
            library: { captureImage(tab: unknown, src: string): Promise<boolean> };
          }
        ).library;
        return library.captureImage(tab, src);
      },
      { url: page.url(), src },
    );
  }

  it("saves the page if needed, sends the image as the browser sees it, and confirms", async () => {
    const api = session.api;
    api.files.set("/static/chart.svg", { type: "image/svg+xml", body: CHART });
    api.files.set("/static/charts.html", {
      type: "text/html; charset=utf-8",
      body: `<!doctype html><html lang="en"><head><title>Charts</title></head><body><article><h1>Charts</h1>
<p>Every saved page passes through a queue of stages, and each stage can be retried on its own.</p>
<p>The snapshot is kept, so extraction can run again later with a better extractor than today.</p>
<img src="${api.url}/static/chart.svg" alt="Queue depth over a day"></article></body></html>`,
    });
    const page = await session.context.newPage();
    await page.goto(`${api.url}/static/charts.html`);
    await page.locator("img").waitFor();
    const saves = api.extensionRequests("POST", /^\/items$/).length;
    // The first answer says the page is still being processed: the extension waits and tries again.
    api.capturesBusy = 1;

    expect(await captureImage(page, `${api.url}/static/chart.svg`)).toBe(true);
    expect(api.extensionRequests("POST", /^\/items$/)).toHaveLength(saves + 1);
    expect(api.extensionRequests("POST", /\/captures$/)).toHaveLength(2);
    const [sent] = api.captures;
    expect(sent?.body).toMatchObject({
      kind: "image",
      source: `${api.url}/static/chart.svg`,
      alt: "Queue depth over a day",
      image: { mediaType: "image/svg+xml", data: btoa(CHART) },
    });
    await expect
      .poll(() => ui(page).locator(".message").textContent())
      .toContain("Image captured to Ink\u00a0&\u00a0Wit");
    // The capture is not a passage to find on the page, so it is never listed as lost (#269).
    await page.waitForTimeout(1000);
    expect(await ui(page).locator(".lost").count()).toBe(0);

    // A second capture on the same page does not save it again.
    expect(await captureImage(page, `${api.url}/static/chart.svg`)).toBe(true);
    expect(api.extensionRequests("POST", /^\/items$/)).toHaveLength(saves + 1);
    await page.close();
  });

  it("reads an image only the page can read, and sends an inline one with the page's address (#267)", async () => {
    const api = session.api;
    api.files.set("/static/inline.html", {
      type: "text/html; charset=utf-8",
      body: `<!doctype html><html lang="en"><head><title>Inline</title></head><body><article><h1>Inline charts</h1>
<p>Every saved page passes through a queue of stages, and each stage can be retried on its own.</p>
<p>The snapshot is kept, so extraction can run again later with a better extractor than today.</p></article></body></html>`,
    });
    const page = await session.context.newPage();
    await page.goto(`${api.url}/static/inline.html`);
    // A blob: address exists only in the page: the service worker could never fetch it.
    const blob = await page.evaluate((svg) => {
      const img = document.createElement("img");
      img.src = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
      img.alt = "x".repeat(3000);
      document.querySelector("article")?.append(img);
      return img.src;
    }, CHART);
    const before = api.captures.length;
    expect(await captureImage(page, blob)).toBe(true);
    expect(api.captures[before]?.body).toMatchObject({
      kind: "image",
      source: blob,
      image: { mediaType: "image/svg+xml", data: btoa(CHART) },
    });
    expect((api.captures[before]?.body as { alt?: string } | undefined)?.alt).toHaveLength(2000);

    // An inline image past the API's 4,000-character address goes with a source made from the
    // page's address, distinct for each image.
    const padded = CHART.replace("<rect", `<!--${"p".repeat(5000)}--><rect`);
    const inline = `data:image/svg+xml;base64,${btoa(padded)}`;
    expect(await captureImage(page, inline)).toBe(true);
    const pageAddress = `${api.url}/static/inline.html`;
    expect(api.captures[before + 1]?.body).toMatchObject({
      source: expect.stringMatching(/#inline-image-[0-9a-f]{16}$/),
      image: { mediaType: "image/svg+xml", data: btoa(padded) },
    });
    const first = (api.captures[before + 1]?.body as { source?: string } | undefined)?.source ?? "";
    expect(first.startsWith(`${pageAddress}#`)).toBe(true);
    const other = `data:image/svg+xml;base64,${btoa(padded.replace("#1f3fb0", "#b01f3f"))}`;
    expect(await captureImage(page, other)).toBe(true);
    const second =
      (api.captures[before + 2]?.body as { source?: string } | undefined)?.source ?? "";
    expect(second).not.toBe(first);
    expect(second.startsWith(`${pageAddress}#inline-image-`)).toBe(true);

    // One the page cannot read (not an image type a capture may be) and too long to send by its
    // address is refused with a message, and nothing is sent.
    const unreadable = `data:text/plain;base64,${btoa("q".repeat(5000))}`;
    expect(await captureImage(page, unreadable)).toBe(false);
    expect(api.captures).toHaveLength(before + 3);
    await expect
      .poll(() => ui(page).locator(".message").textContent())
      .toContain("This image could not be read from the page.");
    await page.close();
  });

  it("reads an image in the page only within its limits (#267)", async () => {
    const api = session.api;
    api.files.set("/static/chart.svg", { type: "image/svg+xml", body: CHART });
    api.files.set("/static/plain.html", {
      type: "text/html; charset=utf-8",
      body: `<!doctype html><html lang="en"><head><title>Plain</title></head><body><p>Plain</p></body></html>`,
    });
    const page = await session.context.newPage();
    await page.goto(`${api.url}/static/plain.html`);
    // The reader runs in the tab the way a capture runs it, through the service worker.
    const read = (src: string, maxBytes: number, types: string[], timeoutMs: number) =>
      session.worker.evaluate(
        async ({ url, args }) => {
          const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === url);
          const library = (
            globalThis as unknown as {
              library: {
                readImageInPage: (
                  src: string,
                  maxBytes: number,
                  types: string[],
                  timeoutMs: number,
                ) => Promise<unknown>;
              };
            }
          ).library;
          const [result] = await chrome.scripting.executeScript({
            target: { tabId: tab?.id as number },
            func: library.readImageInPage,
            args,
          });
          return result?.result ?? null;
        },
        {
          url: page.url(),
          args: [src, maxBytes, types, timeoutMs] as [string, number, string[], number],
        },
      );
    const svg = ["image/svg+xml"];
    const src = `${api.url}/static/chart.svg`;
    expect(await read(src, 1_000_000, svg, 15_000)).toEqual({
      mediaType: "image/svg+xml",
      data: btoa(CHART),
    });
    // Past the size limit, of a type a capture may not be, past the time limit, or not a web or
    // page-local address: not read.
    expect(await read(src, CHART.length - 1, svg, 15_000)).toBeNull();
    expect(await read(src, 1_000_000, ["image/png"], 15_000)).toBeNull();
    expect(await read(src, 1_000_000, svg, 0)).toBeNull();
    expect(await read("javascript:alert(1)", 1_000_000, svg, 15_000)).toBeNull();
    await page.close();
  });
});

describe("a page too large to send (#267)", () => {
  it("is saved by its address, for the server to fetch", async () => {
    const api = session.api;
    api.files.set("/static/huge.html", {
      type: "text/html; charset=utf-8",
      body: `<!doctype html><html lang="en"><head><title>Huge</title></head><body><article><h1>Huge</h1><p id="huge"></p></article></body></html>`,
    });
    const page = await session.context.newPage();
    await page.goto(`${api.url}/static/huge.html`);
    // Text, not scripts or styles, so dropping those does not bring it under the limit.
    await page.evaluate(() => {
      const p = document.getElementById("huge");
      if (p) p.textContent = "w".repeat(20_000_001);
    });
    const saves = api.extensionRequests("POST", /^\/items$/).length;
    const itemId = await session.worker.evaluate(async (url) => {
      const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === url);
      const library = (
        globalThis as unknown as { library: { saveTab(tab: unknown): Promise<string | null> } }
      ).library;
      return library.saveTab(tab);
    }, page.url());
    expect(itemId).toBeTruthy();
    const sent = api.extensionRequests("POST", /^\/items$/);
    expect(sent).toHaveLength(saves + 1);
    expect(sent[saves]?.body).toMatchObject({ url: page.url() });
    expect((sent[saves]?.body as { html?: string } | undefined)?.html).toBeUndefined();
    await page.close();
  });
});
