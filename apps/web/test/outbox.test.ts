// @vitest-environment node
/**
 * Changes made offline in Chromium (epic #131, part 4; decisions 484 to 486): the built app, the
 * API answered from the screens' fixtures with `Idempotency-Key` kept as the API keeps it, and
 * the network switched off and on.
 */
import type { Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type BuiltApp, cached, openControlled, startBuiltApp } from "./built-app";

vi.setConfig({ testTimeout: 90_000 });

let app: BuiltApp;

beforeAll(async () => {
  app = await startBuiltApp({ main: {} });
}, 180_000);

afterAll(async () => {
  await app?.close();
});

const NOTE = {
  id: "n-new",
  itemId: "a1",
  targetType: "highlight",
  targetId: "h-new",
  body: "Written on a plane",
  createdAt: 1,
  updatedAt: 1,
};

/** Notes are answered by the test (the fixtures have none to give). */
function answerNotes() {
  app.answer = (method, path) =>
    method === "POST" && path === "/notes" ? { status: 201, body: NOTE } : undefined;
}

const changes = () => app.calls.filter((c) => c.method !== "GET" && c.path !== "/auth/sign-out");

/** Opens item a1 with the service worker in charge, read once so it opens offline. */
async function openItem() {
  const opened = await openControlled(app, "/items/a1");
  // These tests work in the list of highlights, which is in the item's Details (#352).
  await opened.page.evaluate(() => localStorage.setItem("library-reader-details", "open"));
  await opened.page.reload();
  await opened.page.locator(".reader p").last().waitFor();
  return opened;
}

/** The API URLs kept for the signed-in user, as cache and path. */
async function keptPaths(page: Page) {
  return Object.entries(await cached(page))
    .filter(([name]) => /^library-(api|files|images)-/.test(name))
    .flatMap(([name, urls]) => urls.map((u) => `${name} ${new URL(u).pathname}`))
    .sort();
}

/** This browser's push subscription endpoint, or null. */
const pushEndpoint = (page: Page) =>
  page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    return (await registration.pushManager.getSubscription())?.endpoint ?? null;
  });

/** Highlights a word of the article's last paragraph: selects it, then presses Highlight. */
async function highlightWord(page: Page) {
  const paragraph = page.locator(".reader p").last();
  const box = await paragraph.boundingBox();
  if (!box) throw new Error("no paragraph");
  await page.mouse.dblclick(box.x + 20, box.y + 8);
  await page.getByRole("button", { name: "Highlight", exact: true }).click();
}

/** A choice from the More menu of a row of the details: a highlight's, or a note's (decision 835). */
async function fromMore(row: Locator, name: string) {
  await row.getByRole("button", { name: /^More for this/ }).click();
  await row.getByRole("button", { name, exact: true }).click();
}

/**
 * The note of the highlight just made offline: "Add note" under More, in its own row of the
 * details. The row is found by its id, not as the list's last: the list is in the text's order,
 * and the row is not there yet in the moment after the highlight was made.
 */
async function addNote(page: Page, body: string) {
  await fromMore(page.locator('li[id^="highlight-waiting-"]').last(), "Add note");
  await page.getByRole("textbox", { name: "Note" }).fill(body);
  await page.getByRole("button", { name: "Save note" }).click();
}

/** How many records an outbox store holds. */
async function storeCount(page: Page, name: "changes" | "refused" | "ids") {
  return page.evaluate(
    (store) =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open("library-outbox");
        open.onsuccess = () => {
          const all = open.result.transaction(store).objectStore(store).count();
          all.onsuccess = () => resolve(all.result);
          all.onerror = () => reject(all.error);
        };
        open.onerror = () => reject(open.error);
      }),
    name,
  );
}

async function waitingChanges(page: Page) {
  return page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open("library-outbox");
        open.onsuccess = () => {
          const all = open.result.transaction("changes").objectStore("changes").count();
          all.onsuccess = () => resolve(all.result);
          all.onerror = () => reject(all.error);
        };
        open.onerror = () => reject(open.error);
      }),
  );
}

/** Whether a sender holds the outbox's lock. */
function sending(page: Page) {
  return page.evaluate(async () =>
    (await navigator.locks.query()).held?.some((lock) => lock.name === "library-outbox"),
  );
}

describe("changes made offline", () => {
  it("shows a highlight and a note made offline as waiting, and sends each once", async () => {
    app.signIn("u1");
    answerNotes();
    const { context, page } = await openItem();
    try {
      app.calls.length = 0;
      await context.setOffline(true);
      await highlightWord(page);
      const waiting = page.locator('mark[data-highlight^="waiting-"]');
      await waiting.first().waitFor();
      await addNote(page, "Written on a plane");
      await page.getByText("Waiting to be sent").waitFor();
      expect(await waitingChanges(page)).toBe(2);
      expect(changes()).toEqual([]);

      await context.setOffline(false);
      await expect.poll(() => waitingChanges(page), { timeout: 15_000 }).toBe(0);
      const sent = changes().filter((c) => !c.replayed);
      expect(sent.map((c) => `${c.method} ${c.path}`)).toEqual([
        "POST /items/a1/highlights",
        "POST /notes",
      ]);
      expect(sent.every((c) => c.key)).toBe(true);
      // The note names the highlight by the id the API gave it.
      expect((sent[1]?.body as { targetId?: string } | undefined)?.targetId).toBe("h-new");
      // Sent once each: a repeat would be answered with the kept answer.
      expect(changes().filter((c) => !c.replayed)).toHaveLength(2);
    } finally {
      app.answer = undefined;
      await context.close();
    }
  });

  it("keeps the place in a long recording made offline, the newest alone, and starts there (#512)", async () => {
    app.signIn("u1");
    app.answer = undefined;
    const { context, page } = await openControlled(app, "/items/mm1");
    const talk = "https://media.example.org/shop-talk.mp3";
    const recording = page.locator(`figure[data-media="${talk}"] audio`);
    /** No file loads here, so the player says what one that stops at this second would say. */
    const stopAt = (seconds: number) =>
      recording.evaluate((audio, at) => {
        for (const [name, value] of Object.entries({ readyState: 4, currentTime: at }))
          Object.defineProperty(audio, name, { value, configurable: true });
        audio.dispatchEvent(new Event("pause"));
      }, seconds);
    try {
      await page.reload();
      await recording.waitFor();
      expect(await page.locator("figure[data-place]").getAttribute("data-place")).toBe("2472");
      app.calls.length = 0;
      await context.setOffline(true);
      await stopAt(2500);
      await expect.poll(() => waitingChanges(page)).toBe(1);
      await stopAt(2600);
      await page.waitForTimeout(500);
      expect(await waitingChanges(page)).toBe(1);
      await page.reload();
      await recording.waitFor();
      expect(await page.locator("figure[data-place]").getAttribute("data-place")).toBe("2600");
      expect(changes()).toEqual([]);
      await context.setOffline(false);
      await expect.poll(() => waitingChanges(page), { timeout: 20_000 }).toBe(0);
      const places = changes().filter((call) => call.path === "/items/mm1/media/place");
      expect(places.map((call) => call.body)).toEqual([{ src: talk, at: 2600, duration: 4920 }]);
    } finally {
      await context.close();
    }
  });

  it("makes a link saved offline an item once the network returns", async () => {
    app.signIn("u1");
    const { context, page } = await openControlled(app, "/share");
    try {
      await page.reload();
      // The Add dialog is open (the account is known) before the network goes.
      const field = page.getByPlaceholder(/Paste links/);
      await field.waitFor();
      app.calls.length = 0;
      await context.setOffline(true);
      await field.fill("https://example.com/saved-offline");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await page
        .getByRole("dialog")
        .getByText("kept on this device and will be saved when you are online")
        .waitFor();
      await expect.poll(() => waitingChanges(page)).toBe(1);
      expect(changes()).toEqual([]);
      await context.setOffline(false);
      await expect.poll(() => waitingChanges(page), { timeout: 15_000 }).toBe(0);
      expect(changes().map((c) => `${c.method} ${c.path}`)).toEqual(["POST /items"]);
      expect((changes()[0]?.body as { url?: string } | undefined)?.url).toBe(
        "https://example.com/saved-offline",
      );
    } finally {
      await context.close();
    }
  });

  it("drops a refused change with a notice and sends the rest; sends again after a 409 with Retry-After", async () => {
    app.signIn("u1");
    let busy = 1;
    app.answer = (method, path) => {
      if (method === "POST" && path === "/notes")
        return { status: 404, body: { error: "The highlight was deleted" } };
      // The API was still applying the first try: told to send it again.
      if (method === "POST" && path === "/items" && busy-- > 0)
        return { status: 409, body: { error: "busy" }, headers: { "Retry-After": "1" } };
      return undefined;
    };
    const { context, page } = await openItem();
    try {
      app.calls.length = 0;
      await context.setOffline(true);
      await highlightWord(page);
      await addNote(page, "Refused later");
      await page.getByText("Waiting to be sent").waitFor();
      await page.goto(`${app.origin}/share`);
      const field = page.getByPlaceholder(/Paste links/);
      await field.fill("https://example.com/after-a-refusal");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect.poll(() => waitingChanges(page)).toBe(3);

      await context.setOffline(false);
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await page.getByText("1 change could not be applied").waitFor({ timeout: 15_000 });
      await page.getByText(/Note “Refused later”: The highlight was deleted/).waitFor();
      await expect.poll(() => waitingChanges(page), { timeout: 15_000 }).toBe(0);
      const saves = changes().filter((c) => c.path === "/items");
      // Sent again after the 409 with Retry-After, under the same key.
      expect(saves.length).toBe(2);
      expect(saves[0]?.key).toBe(saves[1]?.key);
      await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
      await page
        .locator(".outbox-notice")
        .getByRole("button", { name: "Close the notice" })
        .click();
      await expect.poll(() => page.getByText("1 change could not be applied").count()).toBe(0);
    } finally {
      app.answer = undefined;
      await context.close();
    }
  });

  it("keeps a row marked as read offline away after a reload, and sends it once (#959)", async () => {
    app.signIn("u1");
    app.answer = undefined;
    const { context, page } = await openControlled(app);
    try {
      const row = page.getByText("The bitter lesson, revisited");
      await page.reload();
      await row.first().waitFor();
      await expect
        .poll(async () => (await keptPaths(page)).includes("library-api-u1 /drafts"), {
          timeout: 30_000,
        })
        .toBe(true);
      await context.setOffline(true);
      app.calls.length = 0;
      await page
        .getByRole("button", { name: "Mark as read: The bitter lesson, revisited" })
        .click();
      await expect.poll(() => waitingChanges(page)).toBe(1);
      await page.reload();
      await page.locator("main li").first().waitFor();
      expect(
        await page.locator("main li").filter({ hasText: "The bitter lesson, revisited" }).count(),
      ).toBe(0);
      // It is on the shelf it went to, and the shell says that it waits.
      await page.goto(`${app.origin}/?shelf=all&in=done`);
      await page
        .locator("main li")
        .filter({ hasText: "The bitter lesson, revisited" })
        .first()
        .waitFor();
      await page.locator(".unsent").getByText("1 change waits to be sent").waitFor();

      await context.setOffline(false);
      await expect.poll(() => waitingChanges(page), { timeout: 15_000 }).toBe(0);
      expect(
        changes()
          .filter((c) => c.path === "/items/a1/shelf")
          .map((c) => c.body),
      ).toEqual([{ shelf: "done" }]);
      await expect.poll(() => page.locator(".unsent").count()).toBe(0);
    } finally {
      await context.close();
    }
  });

  it("keeps a note on a page of the Encyclopedia and a read entry made offline (#960)", async () => {
    app.signIn("u1");
    app.answer = (method, path) =>
      method === "POST" && path === "/notes"
        ? { status: 201, body: { ...NOTE, itemId: null, targetType: "page", targetId: "pg1" } }
        : undefined;
    const { context, page } = await openControlled(app, "/encyclopedia/pg1");
    try {
      await page.reload();
      await page.locator(".page-body").first().waitFor();
      const unread = "en1";
      await page.goto(`${app.origin}/periodicals/entries/${unread}`);
      await page.locator("main").waitFor();
      await page.waitForLoadState("networkidle");
      await page.goto(`${app.origin}/encyclopedia/pg1`);
      await page.locator(".page-body").first().waitFor();

      await context.setOffline(true);
      app.calls.length = 0;
      await page.getByRole("button", { name: "Add a note to this page" }).click();
      await page.getByRole("textbox", { name: /note/i }).last().fill("Written on a plane");
      await page.getByRole("button", { name: "Save note" }).click();
      // The field holds the same words: the note is kept once it waits.
      await expect.poll(() => waitingChanges(page)).toBe(1);
      await page.getByText("Written on a plane").first().waitFor();
      await page.reload();
      await page.getByText("Written on a plane").first().waitFor();
      await page.goto(`${app.origin}/periodicals/entries/${unread}`);
      // Opening an entry marks it read (decision 434).
      await expect.poll(() => waitingChanges(page)).toBe(2);

      await context.setOffline(false);
      await expect.poll(() => waitingChanges(page), { timeout: 15_000 }).toBe(0);
      expect(
        changes()
          .filter((c) => c.path === "/notes" || c.path.endsWith("/read"))
          .map((c) => `${c.method} ${c.path}`),
      ).toEqual(["POST /notes", `POST /entries/${unread}/read`]);
    } finally {
      app.answer = undefined;
      await context.close();
    }
  });

  it("does not go round and round when the API refuses a member who is signed in (#853)", async () => {
    app.signIn("u1");
    const { context, page } = await openItem();
    try {
      await context.setOffline(true);
      await highlightWord(page);
      await expect.poll(() => waitingChanges(page)).toBe(1);
      app.answer = (method, path) =>
        method === "POST" && path === "/items/a1/highlights"
          ? { status: 401, body: { error: "not this session" } }
          : undefined;
      app.calls.length = 0;
      await context.setOffline(false);
      const tries = () => changes().filter((c) => c.path === "/items/a1/highlights").length;
      await expect.poll(tries, { timeout: 15_000 }).toBeGreaterThan(1);
      await page.waitForTimeout(2_000);
      // Once, once more after the session was found to be there, and what Background Sync adds.
      expect(tries()).toBeLessThanOrEqual(4);
      // It is kept, and nobody was asked to sign in for nothing.
      expect(await waitingChanges(page)).toBe(1);
      expect(await page.getByRole("dialog", { name: "Sign in again" }).count()).toBe(0);
    } finally {
      app.answer = undefined;
      await context.close();
    }
  });

  it("sends nothing for a highlight made and deleted while offline (#271)", async () => {
    app.signIn("u1");
    const { context, page } = await openItem();
    try {
      app.calls.length = 0;
      await context.setOffline(true);
      await highlightWord(page);
      const made = page.locator('li[id^="highlight-waiting-"]');
      await made.waitFor();
      expect(await waitingChanges(page)).toBe(1);
      // Never tried while offline, so deleting it drops it instead of queueing its removal.
      await fromMore(made, "Delete highlight");
      await expect.poll(() => waitingChanges(page)).toBe(0);
      await expect.poll(() => sending(page)).toBe(false);

      await context.setOffline(false);
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await page.waitForTimeout(500);
      expect(changes()).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it("drops a waiting edit of a note removed offline, and sends only the removal (#271)", async () => {
    app.signIn("u1");
    const { context, page } = await openItem();
    try {
      app.calls.length = 0;
      await context.setOffline(true);
      // The fixtures' note n1, on highlight h2: edited, then removed, while offline.
      const row = page.locator("#highlight-h2");
      await fromMore(row, "Edit note");
      await page.getByRole("textbox", { name: "Note" }).fill("Edited offline");
      await page.getByRole("button", { name: "Save note" }).click();
      await expect.poll(() => waitingChanges(page)).toBe(1);
      await fromMore(row, "Remove note");
      // The edit is dropped before anything could send it: only the removal waits.
      await expect.poll(() => waitingChanges(page)).toBe(1);

      await context.setOffline(false);
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await expect.poll(() => waitingChanges(page), { timeout: 15_000 }).toBe(0);
      expect(changes().map((c) => `${c.method} ${c.path}`)).toEqual(["DELETE /notes/n1"]);
    } finally {
      await context.close();
    }
  });

  it("keeps a change at once while a send hangs, and sends it after (#271)", async () => {
    app.signIn("u1");
    const { context, page } = await openItem();
    try {
      app.answer = (method, path) =>
        method === "PATCH" && path === "/notes/n1"
          ? {
              status: 200,
              body: { ...NOTE, id: "n1", targetId: "h2", body: "Edited on a slow line" },
            }
          : undefined;
      app.calls.length = 0;
      // A sender that holds the outbox and does not finish, as on a connection that hangs.
      await page.evaluate(() => {
        void navigator.locks.request(
          "library-outbox",
          () =>
            new Promise<void>((resolve) => {
              (window as unknown as { release: () => void }).release = resolve;
            }),
        );
      });
      await expect.poll(() => sending(page)).toBe(true);
      const row = page.locator("#highlight-h2");
      await fromMore(row, "Edit note");
      await page.getByRole("textbox", { name: "Note" }).fill("Edited on a slow line");
      await page.getByRole("button", { name: "Save note" }).click();
      // Kept on the device while the sender still holds the outbox.
      await expect.poll(() => waitingChanges(page)).toBe(1);
      expect(changes()).toEqual([]);

      await page.evaluate(() => (window as unknown as { release: () => void }).release());
      await expect.poll(() => waitingChanges(page), { timeout: 15_000 }).toBe(0);
      expect(changes().map((c) => `${c.method} ${c.path}`)).toEqual(["PATCH /notes/n1"]);
    } finally {
      app.answer = undefined;
      await context.close();
    }
  });

  it("answers a change sent by another flush first with the API's answer or refusal (#271)", async () => {
    app.signIn("u1");
    const { context, page } = await openItem();
    try {
      for (const refuse of [false, true]) {
        app.answer = (method, path) =>
          method === "PATCH" && path === "/notes/n1"
            ? { status: 200, body: { ...NOTE, id: "n1", targetId: "h2", body: `Edit ${refuse}` } }
            : refuse && method === "POST" && path === "/items/a1/highlights"
              ? { status: 422, body: { error: "The quote is not in the item" } }
              : undefined;
        app.calls.length = 0;
        await page.evaluate(() => {
          void navigator.locks.request(
            "library-outbox",
            () =>
              new Promise<void>((resolve) => {
                (window as unknown as { release: () => void }).release = resolve;
              }),
          );
        });
        await expect.poll(() => sending(page)).toBe(true);
        // First a note edit, then a highlight: the edit's flush sends both, so the highlight's
        // own flush finds its answer already taken by another sender.
        await fromMore(page.locator("#highlight-h2"), "Edit note");
        await page.getByRole("textbox", { name: "Note" }).fill(`Edit ${refuse}`);
        await page.getByRole("button", { name: "Save note" }).click();
        await expect.poll(() => waitingChanges(page)).toBe(1);
        await highlightWord(page);
        await expect.poll(() => waitingChanges(page)).toBe(2);
        await page.evaluate(() => (window as unknown as { release: () => void }).release());
        await expect.poll(() => waitingChanges(page), { timeout: 15_000 }).toBe(0);
        expect(changes().map((c) => `${c.method} ${c.path}`)).toEqual([
          "PATCH /notes/n1",
          "POST /items/a1/highlights",
        ]);
        if (refuse) {
          // Told where the highlight was made; the notice, shown for a moment too, is taken back.
          await page.getByText("The quote is not in the item").first().waitFor();
          await expect.poll(() => page.getByText("The quote is not in the item").count()).toBe(1);
        } else {
          // The highlight has the API's id, not a waiting one, and nothing says it waits.
          await expect.poll(() => page.locator('li[id^="highlight-waiting-"]').count()).toBe(0);
          expect(await page.getByText("Waiting to be sent").count()).toBe(0);
        }
      }
    } finally {
      app.answer = undefined;
      await context.close();
    }
  });

  it("answers a change another tab sent first from the stored id or refusal (#271)", async () => {
    app.signIn("u1");
    const { context, page } = await openItem();
    const other = await context.newPage();
    try {
      await other.goto(`${app.origin}/items/a1`);
      await other.locator(".reader p").last().waitFor();
      for (const refuse of [false, true]) {
        app.answer = (method, path) =>
          refuse && method === "POST" && path === "/items/a1/highlights"
            ? { status: 422, body: { error: "The quote is not in the item" } }
            : undefined;
        app.calls.length = 0;
        // The other tab holds the lock, then asks to send: its sender is first in line, so it sends
        // this tab's highlight, and this tab's own sender finds nothing in memory to answer with.
        await other.evaluate(() => {
          void navigator.locks.request(
            "library-outbox",
            () =>
              new Promise<void>((resolve) => {
                (window as unknown as { release: () => void }).release = resolve;
              }),
          );
        });
        await expect.poll(() => sending(other)).toBe(true);
        await other.evaluate(() => window.dispatchEvent(new Event("online")));
        await highlightWord(page);
        await expect.poll(() => waitingChanges(page)).toBe(1);
        await other.evaluate(() => (window as unknown as { release: () => void }).release());
        await expect.poll(() => waitingChanges(page), { timeout: 15_000 }).toBe(0);
        expect(changes().map((c) => `${c.method} ${c.path}`)).toEqual([
          "POST /items/a1/highlights",
        ]);
        if (refuse) {
          // The stored refusal is thrown here, with the API's words, and then forgotten.
          await page.getByText("The quote is not in the item").first().waitFor();
          await expect.poll(() => page.getByText("The quote is not in the item").count()).toBe(1);
          await expect.poll(() => storeCount(page, "refused")).toBe(0);
        } else {
          // The highlight has the API's id, not a waiting one, and nothing says it waits.
          await expect.poll(() => page.locator('li[id^="highlight-waiting-"]').count()).toBe(0);
          expect(await page.getByText("Waiting to be sent").count()).toBe(0);
        }
      }
    } finally {
      app.answer = undefined;
      await context.close();
    }
  });

  it("drops a note made on a highlight the API refused, without sending it", async () => {
    app.signIn("u1");
    app.answer = (method, path) =>
      method === "POST" && path === "/items/a1/highlights"
        ? { status: 422, body: { error: "The quote is not in the item" } }
        : undefined;
    const { context, page } = await openItem();
    try {
      app.calls.length = 0;
      await context.setOffline(true);
      await highlightWord(page);
      const waitingHighlight = page.locator('li[id^="highlight-waiting-"]');
      await fromMore(waitingHighlight, "Add note");
      await page.getByRole("textbox", { name: "Note" }).fill("On a refused highlight");
      await page.getByRole("button", { name: "Save note" }).click();
      await page.getByText("Waiting to be sent").waitFor();
      await expect.poll(() => waitingChanges(page)).toBe(2);
      await page.waitForTimeout(300);
      await expect.poll(() => sending(page)).toBe(false);

      await context.setOffline(false);
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await page.getByText("2 changes could not be applied").waitFor({ timeout: 15_000 });
      await page
        .getByText(/Note “On a refused highlight”: what it was on could not be saved/)
        .waitFor();
      expect(changes().map((c) => `${c.method} ${c.path}`)).toEqual(["POST /items/a1/highlights"]);
    } finally {
      app.answer = undefined;
      await context.close();
    }
  });

  it("does not send again a route's own 409", async () => {
    app.signIn("u1");
    app.answer = (method, path) =>
      method === "PUT" && path === "/items/a1/shelf"
        ? { status: 409, body: { error: "The item is in Deleted" } }
        : undefined;
    const { context, page } = await openItem();
    try {
      app.calls.length = 0;
      await context.setOffline(true);
      await page
        .getByRole("button", { name: /^Mark as read/ })
        .first()
        .click();
      await expect.poll(() => waitingChanges(page)).toBe(1);
      // The try made while offline has ended before the network returns.
      await page.waitForTimeout(300);
      await expect.poll(() => sending(page)).toBe(false);
      await context.setOffline(false);
      await page.getByText("1 change could not be applied").waitFor({ timeout: 15_000 });
      expect(changes().filter((c) => c.path === "/items/a1/shelf")).toHaveLength(1);
    } finally {
      app.answer = undefined;
      await context.close();
    }
  });

  it("discards waiting and refused changes when the owner chooses, and forgets the waiting ids (#249)", async () => {
    app.signIn("u1");
    answerNotes();
    // The API is busy: the highlight stays waiting, online.
    app.answer = (method, path) =>
      method === "POST" && path === "/items/a1/highlights"
        ? { status: 503, body: { error: "Busy" }, headers: { "Retry-After": "600" } }
        : undefined;
    const { context, page } = await openItem();
    try {
      await highlightWord(page);
      await expect.poll(() => waitingChanges(page)).toBe(1);
      // A change refused earlier, and a waiting id the API gave a real id for.
      await page.evaluate(
        () =>
          new Promise<void>((resolve, reject) => {
            const open = indexedDB.open("library-outbox");
            open.onsuccess = () => {
              const tx = open.result.transaction(["refused", "ids"], "readwrite");
              tx.objectStore("refused").add({
                user: "u1",
                key: "k-refused",
                label: "Note “Gone”",
                error: "what it was on could not be saved",
                at: 1,
              });
              tx.objectStore("ids").put("h-real", "waiting-old");
              tx.oncomplete = () => resolve();
              tx.onerror = () => reject(tx.error);
            };
            open.onerror = () => reject(open.error);
          }),
      );
      await page.getByRole("button", { name: /Dana/ }).first().click();
      await page.getByRole("button", { name: "Sign out" }).click();
      await page.getByRole("button", { name: "Discard and sign out" }).click();
      await expect.poll(() => storeCount(page, "changes"), { timeout: 15_000 }).toBe(0);
      expect(await storeCount(page, "refused")).toBe(0);
      expect(await storeCount(page, "ids")).toBe(0);
    } finally {
      app.answer = undefined;
      await context.close();
    }
  });

  it("asks at sign-out, keeps changes through an expired session, and discards them for another user", async () => {
    app.signIn("u1");
    answerNotes();
    const { context, page } = await openItem();
    try {
      await context.setOffline(true);
      await highlightWord(page);
      await page.locator('mark[data-highlight^="waiting-"]').first().waitFor();
      expect(await waitingChanges(page)).toBe(1);

      // Signing out asks first.
      await page.getByRole("button", { name: /Dana/ }).first().click();
      await page.getByRole("button", { name: "Sign out" }).click();
      await page.getByRole("dialog", { name: "1 change has not been sent" }).waitFor();
      await page.getByRole("button", { name: "Stay signed in" }).click();
      expect(await waitingChanges(page)).toBe(1);
      // Discarding offline cannot sign out: it says so, and the change is not thrown away (#249).
      const keptBefore = await keptPaths(page);
      expect(keptBefore.length).toBeGreaterThan(0);
      const subscriptionBefore = await pushEndpoint(page);
      await page.getByRole("button", { name: /Dana/ }).first().click();
      await page.getByRole("button", { name: "Sign out" }).click();
      await page.getByRole("button", { name: "Discard and sign out" }).click();
      await page.getByRole("alert").filter({ hasText: "Could not sign out" }).waitFor();
      expect(await waitingChanges(page)).toBe(1);
      // The kept copies and the push subscription are as they were too.
      expect(await keptPaths(page)).toEqual(keptBefore);
      expect(await pushEndpoint(page)).toBe(subscriptionBefore);

      // The session expires: nothing is sent or lost; the same user signing in sends it.
      app.signIn(null);
      app.calls.length = 0;
      await context.setOffline(false);
      // The outbox tries, is told the session is gone, and keeps the change.
      await expect
        .poll(() => app.calls.some((c) => c.path === "/items/a1/highlights"), { timeout: 15_000 })
        .toBe(true);
      expect(await waitingChanges(page)).toBe(1);
      app.signIn("u1");
      await page.reload();
      await expect.poll(() => waitingChanges(page), { timeout: 15_000 }).toBe(0);

      // Another user signing in discards the first one's waiting changes.
      await context.setOffline(true);
      await highlightWord(page);
      await expect.poll(() => waitingChanges(page)).toBe(1);
      app.signIn("u2");
      app.calls.length = 0;
      await context.setOffline(false);
      await page.goto(`${app.origin}/`);
      await expect.poll(() => waitingChanges(page), { timeout: 15_000 }).toBe(0);
      // Any try the first user's page made was refused: nothing went into the other account.
      // (The page itself may have loaded again as the second user's, and read what is there.)
      expect(changes().filter((c) => c.path === "/items/a1/highlights" && !c.otherUser)).toEqual(
        [],
      );
    } finally {
      app.answer = undefined;
      await context.close();
    }
  });

  it("sends the outbox from the service worker with no page open (Background Sync)", async () => {
    app.signIn("u1");
    const { context, page } = await openItem();
    try {
      const cdp = await context.newCDPSession(page);
      await cdp.send("ServiceWorker.enable");
      const registration = await page.evaluate(
        async () => (await navigator.serviceWorker.getRegistration())?.scope ?? "",
      );
      const ids: string[] = [];
      cdp.on("ServiceWorker.workerRegistrationUpdated", (event) => {
        for (const r of event.registrations)
          if (r.scopeURL === registration) ids.push(r.registrationId);
      });
      await cdp.send("ServiceWorker.disable");
      await cdp.send("ServiceWorker.enable");
      await expect.poll(() => ids.length).toBeGreaterThan(0);

      // A second page keeps the browser context's service worker reachable over CDP.
      const other = await context.newPage();
      await other.goto(`${app.origin}/sw.js`);
      app.calls.length = 0;
      // Chromium's offline emulation does not reach the service worker, which may answer the sync
      // registered with the change at once: the API is unreachable for it too until the test
      // fires the sync itself.
      app.answer = (method) =>
        method === "POST" ? { status: 503, body: { error: "unreachable" } } : undefined;
      await context.setOffline(true);
      await highlightWord(page);
      await expect.poll(() => waitingChanges(page)).toBe(1);
      await page.close();
      expect(changes().filter((c) => c.method === "POST").length).toBeLessThanOrEqual(1);

      app.answer = undefined;
      app.calls.length = 0;
      await context.setOffline(false);
      const cdpOther = await context.newCDPSession(other);
      await cdpOther.send("ServiceWorker.enable");
      await cdpOther.send("ServiceWorker.dispatchSyncEvent", {
        origin: app.origin,
        registrationId: ids[0] as string,
        tag: "library-outbox",
        lastChance: false,
      });
      // The highlight is made once. The closed page's own request can still reach the API once the
      // network is back: Chromium holds it while offline and sends it after the page has gone, so
      // the page never learns it was sent, and the service worker sends the change again with the
      // same Idempotency-Key, which the API answers from what it kept (decision 485, #209).
      const made = () => changes().filter((c) => !c.replayed);
      await expect
        .poll(() => made().map((c) => `${c.method} ${c.path}`), { timeout: 15_000 })
        .toEqual(["POST /items/a1/highlights"]);
      expect(new Set(changes().map((c) => c.key)).size).toBe(1);
    } finally {
      app.answer = undefined;
      await context.close();
    }
  });
});

describe("a draft's words (#934, decision 1540)", () => {
  const sent = () =>
    app.calls
      .filter((call) => call.method === "PATCH" && call.path === "/drafts/dr1")
      .map((call) => (call.body as { body: string }).body);

  it("are sent when the tab is closed on the last key", async () => {
    app.signIn("u1");
    app.answer = undefined;
    const { context, page } = await openControlled(app, "/desk/drafts/dr1");
    try {
      app.calls.length = 0;
      await page.getByRole("textbox", { name: "Draft" }).fill("Typed, and closed at once.");
      await page.close({ runBeforeUnload: true });
      await expect.poll(sent, { timeout: 10_000 }).toEqual(["Typed, and closed at once."]);
    } finally {
      await context.close();
    }
  });

  it("are there after a reload without a network, count at sign-out, and go when it is back", async () => {
    app.signIn("u1");
    app.answer = undefined;
    const { context, page } = await openControlled(app, "/desk/drafts/dr1");
    try {
      const editor = page.getByRole("textbox", { name: "Draft" });
      // Read once with the service worker in charge, so it opens offline.
      await page.reload();
      await editor.waitFor();
      // Chromium lets a request of a page that was just loaded through now and then, offline or
      // not, so the API takes none meanwhile either.
      app.answer = (method, path) =>
        method === "PATCH" && path === "/drafts/dr1"
          ? { status: 503, body: { error: "Away." } }
          : undefined;
      await context.setOffline(true);
      await editor.fill("Written on a train.");
      await page.getByText("Not saved", { exact: true }).waitFor();
      await page.reload();
      await expect.poll(() => editor.inputValue()).toBe("Written on a train.");
      await page.getByRole("button", { name: "Dana" }).click();
      await page.getByRole("button", { name: "Sign out" }).click();
      await page.getByRole("dialog", { name: "1 change has not been sent" }).waitFor();
      await page.getByRole("button", { name: "Stay signed in" }).click();
      app.calls.length = 0;
      app.answer = undefined;
      await context.setOffline(false);
      await expect.poll(sent, { timeout: 10_000 }).toEqual(["Written on a train."]);
      await page.getByText("Saved", { exact: true }).waitFor();
    } finally {
      await context.close();
    }
  });
});
