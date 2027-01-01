/**
 * Decision 507: the extension has no host permission, not even for its API. It connects once,
 * through its own page and the API's sign-in hand-off, and then calls the API as any other origin
 * would: cross-origin, with its own session as a bearer token and no cookie.
 */
import type { Page } from "playwright";
import { describe, expect, it } from "vitest";
import { clickSave, launch, type Session } from "./browser.ts";

/** The connect page the extension opens when it is installed. */
async function connectPage(session: Session): Promise<Page> {
  const isConnect = (page: Page) =>
    /^chrome-extension:\/\/[a-p]{32}\/connect\.html$/.test(page.url());
  const page =
    session.context.pages().find(isConnect) ??
    (await session.context.waitForEvent("page", { predicate: isConnect }));
  // Its button is in the page before its script is: a click in between does nothing.
  await page.waitForLoadState();
  return page;
}

async function connect(session: Session): Promise<Page> {
  const page = await connectPage(session);
  const [handOff] = await Promise.all([
    session.context.waitForEvent("page"),
    page.getByRole("button", { name: "Connect", exact: true }).click(),
  ]);
  await expect.poll(() => page.locator("#status").textContent()).toContain("Connected as Ada.");
  // The tab that handed it over says so only once the extension has answered it (#780).
  await expect.poll(() => handOff.locator("#status").textContent()).toBe("Connected");
  await handOff.close();
  return page;
}

const sync = (session: Session) =>
  session.worker.evaluate(async () => {
    const library = (globalThis as unknown as { library: { sync(): Promise<unknown> } }).library;
    try {
      await library.sync();
      return "ok";
    } catch (error) {
      return (error as Error).message;
    }
  });

describe("connecting the extension", () => {
  it("reaches the API with no host permission: its own session, cross-origin, no cookie", async () => {
    const session = await launch({ everySite: false });
    try {
      const { api } = session;
      api.requireSession = true;
      const manifest = await session.worker.evaluate(() => chrome.runtime.getManifest());
      expect(manifest.host_permissions).toBeUndefined();
      expect(manifest.content_scripts).toBeUndefined();

      // Not connected: the API refuses, and the extension holds no session.
      expect(await sync(session)).toBe("sign in first");

      // The name stays on one line in the heading, before and after (#392, docs/brand.md).
      const waiting = await connectPage(session);
      expect(await waiting.locator("#title").textContent()).toBe("Connect to Ink\u00a0&\u00a0Wit");
      const page = await connect(session);
      expect(await page.locator("#title").textContent()).toBe("Connected to Ink\u00a0&\u00a0Wit");
      expect(await page.getByRole("button", { name: "Connect", exact: true }).isVisible()).toBe(
        false,
      );
      // Node's URL gives no origin for this scheme.
      const origin = `chrome-extension://${new URL(page.url()).host}`;
      const handOff = api.requests.find((r) => r.path.startsWith("/extension-sign-in"));
      expect(handOff?.path).toBe(`/extension-sign-in?extension=${new URL(page.url()).host}`);

      // Connecting pulls the saved pages; every call carries the token and no cookie.
      await expect.poll(() => api.extensionRequests("GET", /^\/changes/).length).toBeGreaterThan(1);
      expect(await sync(session)).toBe("ok");
      const call = api.extensionRequests("GET", /^\/changes/).at(-1);
      expect(call?.origin).toBe(origin);
      expect(call?.authorization).toBe(`Bearer ${[...api.sessions][0]}`);
      expect(call?.cookie).toBeUndefined();
      // Without a host permission the browser asks first: a preflight came before the call.
      expect(
        api.requests.some((r) => r.method === "OPTIONS" && r.path.startsWith("/changes")),
      ).toBe(true);
    } finally {
      await session.close();
    }
  });

  it("tells the tab that handed the connection over when it failed (#780)", async () => {
    const session = await launch({ everySite: false });
    try {
      session.api.refuseCodes = true;
      const page = await connectPage(session);
      const [handOff] = await Promise.all([
        session.context.waitForEvent("page"),
        page.getByRole("button", { name: "Connect", exact: true }).click(),
      ]);
      await expect
        .poll(() => page.locator("#status").textContent())
        .toBe("Not connected. This code is not valid. Try again.");
      await expect.poll(() => handOff.locator("#status").textContent()).toBe("Not connected");

      // The page says where the button is, which keys there are and which version this is.
      expect(await page.locator("ol").textContent()).toContain("Pin the button.");
      const keys = await page.locator("kbd:visible").allTextContents();
      expect(keys.map((key) => key.replaceAll("+", ""))).toEqual(["AltShiftS", "AltShiftH"]);
      expect(await page.locator(".version").textContent()).toMatch(/^Version \d+\.\d+\.\d+$/);
    } finally {
      await session.close();
    }
  });

  it("disconnects from its connect page, ending the session on the API too (#240)", async () => {
    const session = await launch({ everySite: false });
    try {
      const { api } = session;
      api.requireSession = true;
      const first = await connect(session);
      await first.close();
      expect(api.sessions.size).toBe(1);

      // The toolbar button's menu has the item (updating an item that is not there fails), and
      // choosing it opens the page, which knows it is connected. A test cannot open that menu.
      expect(
        await session.worker.evaluate(() =>
          chrome.contextMenus.update("library-connection", {}).then(
            () => "there",
            (error: Error) => error.message,
          ),
        ),
      ).toBe("there");
      const [page] = await Promise.all([
        session.context.waitForEvent("page"),
        session.worker.evaluate(() =>
          (
            globalThis as unknown as {
              library: { menuClicked(info: { menuItemId: string }): void };
            }
          ).library.menuClicked({ menuItemId: "library-connection" }),
        ),
      ]);
      const disconnect = page.getByRole("button", { name: "Disconnect" });
      await expect.poll(() => disconnect.isVisible()).toBe(true);
      expect(await page.locator("#title").textContent()).toBe("Connected to Ink\u00a0&\u00a0Wit");
      expect(await page.getByRole("button", { name: "Connect", exact: true }).isVisible()).toBe(
        false,
      );

      await disconnect.click();
      await expect.poll(() => page.locator("#status").textContent()).toContain("Disconnected.");
      expect(api.sessions.size).toBe(0);
      const ended = api.extensionRequests("DELETE", /^\/extension\/sessions$/).at(-1);
      expect(ended?.authorization).toMatch(/^Bearer token-/);
      const stored = await session.worker.evaluate(() => chrome.storage.local.get("session"));
      expect(stored.session).toBeUndefined();
      expect(await page.getByRole("button", { name: "Connect", exact: true }).isVisible()).toBe(
        true,
      );
      expect(await sync(session)).toBe("sign in first");

      // A session the API refuses had ended already: nothing is left in Membership to end.
      await connect(session);
      api.endSessionStatus = 401;
      await page.reload();
      await expect.poll(() => disconnect.isVisible()).toBe(true);
      await disconnect.click();
      await expect
        .poll(() => page.locator("#status").textContent())
        .toBe("Disconnected. Connect again to save from this computer.");
      // With no answer, it says the connection may still show in Membership.
      await connect(session);
      api.endSessionStatus = 503;
      await page.reload();
      await expect.poll(() => disconnect.isVisible()).toBe(true);
      await disconnect.click();
      await expect
        .poll(() => page.locator("#status").textContent())
        .toContain("could not be reached");
    } finally {
      await session.close();
    }
  });

  it("forgets a session the API no longer knows, and offers to connect on the next save", async () => {
    const session = await launch({ everySite: false, apiSite: true });
    try {
      const { api } = session;
      api.requireSession = true;
      api.files.set("/static/plain.html", {
        type: "text/html; charset=utf-8",
        body: `<!doctype html><html lang="en"><head><title>Plain</title></head><body><article><h1>Plain</h1>
<p>Every saved page passes through a queue of stages, and each stage can be retried on its own.</p>
</article></body></html>`,
      });
      const connectTab = await connect(session);
      await connectTab.close();
      const page = await session.context.newPage();
      await page.goto(`${api.url}/static/plain.html`);
      expect(await clickSave(session, page)).toBeTruthy();

      // The owner's session ends on the API's side.
      api.sessions.clear();
      expect(await clickSave(session, page)).toBeNull();
      const message = page.locator("library-extension-ui .message");
      await expect
        .poll(() => message.textContent())
        .toContain("Connect the extension to Ink\u00a0&\u00a0Wit to save.");
      const stored = await session.worker.evaluate(() => chrome.storage.local.get("session"));
      expect(stored.session).toBeUndefined();

      // Its button opens the connect page, and connecting there makes the save work again.
      const [opened] = await Promise.all([
        session.context.waitForEvent("page"),
        message.getByRole("button", { name: "Connect", exact: true }).click(),
      ]);
      expect(opened.url()).toMatch(/\/connect\.html$/);
      // The page that waited is offered there, by its title, and saved in its own tab (#780).
      const connected = await connect(session);
      await expect
        .poll(() => connected.locator("#status").textContent())
        .toContain("“Plain” is not saved yet.");
      const saves = api.extensionRequests("POST", /^\/items$/).length;
      await connected.getByRole("button", { name: "Save that page" }).click();
      await expect
        .poll(() => page.locator("library-extension-ui .confirmation").textContent())
        .toContain("Already in your library");
      expect(api.extensionRequests("POST", /^\/items$/)).toHaveLength(saves + 1);
      await connected.reload();
      await expect
        .poll(() => connected.locator("#status").textContent())
        .toContain("Disconnect the extension");
      expect(await connected.getByRole("button", { name: "Save that page" }).isVisible()).toBe(
        false,
      );
    } finally {
      await session.close();
    }
  });
});
