// @vitest-environment node
/**
 * Offline reading in Chromium (epic #131, part 3; decisions 483 and 525): the built app on a
 * local server, the API answered from the screens' fixtures, and the network switched off.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { makePdf } from "../../../packages/extractor/test/make-pdf.ts";
import { FILE_LIMIT, FILES_LIMIT, keptRoute, OFFLINE_MESSAGE } from "../src/offline-rules";
import { type BuiltApp, cached, openControlled, startBuiltApp } from "./built-app";

vi.setConfig({ testTimeout: 90_000 });

let app: BuiltApp;

beforeAll(async () => {
  const pdf = makePdf([
    { texts: [{ text: "Attention is all you need", x: 72, y: 100, size: 18 }] },
  ]);
  app = await startBuiltApp({ main: {} }, { pdf });
}, 180_000);

afterAll(async () => {
  await app?.close();
});

/** The API URLs kept for a user, as paths. */
async function keptPaths(page: Awaited<ReturnType<typeof openControlled>>["page"]) {
  const all = await cached(page);
  return Object.entries(all)
    .filter(([name]) => /^library-(api|files|images)-/.test(name))
    .flatMap(([name, urls]) => urls.map((u) => `${name} ${new URL(u).pathname}`));
}

/** Waits until the Reading shelf has been read ahead (the PDF's file is the last of it). */
async function readAhead(page: Awaited<ReturnType<typeof openControlled>>["page"]) {
  await expect
    .poll(async () => (await keptPaths(page)).join("\n"), { timeout: 30_000, interval: 300 })
    .toMatch(/library-files-u1 \/items\/p1\/file/);
}

describe("offline reading", () => {
  it("opens the Library as last seen, and a Reading item never opened with its text, highlights and PDF", async () => {
    app.signIn("u1");
    // The PDF's one page (the fixtures' layout has none).
    app.answer = (_method, path) =>
      path === "/items/p1/layout"
        ? { status: 200, body: { pages: [{ width: 612, height: 792, spans: [] }] } }
        : undefined;
    const { context, page } = await openControlled(app);
    await readAhead(page);
    // Seen once with the service worker in charge.
    await page.reload();
    await page.getByText("The bitter lesson, revisited").first().waitFor();
    await expect.poll(() => keptPaths(page)).toContain("library-api-u1 /items/a1/content");

    await context.setOffline(true);
    await page.reload();
    await page.getByText("The bitter lesson, revisited").first().waitFor();
    // The shell says so.
    await page.locator(".offline-badge").first().waitFor({ state: "attached" });
    expect(await page.getByText("Offline", { exact: true }).count()).toBeGreaterThan(0);

    // Never opened: its text and its highlights come from what was read ahead.
    await page.goto(`${app.origin}/items/a1`);
    await page.locator('[data-testid="reader"] mark').first().waitFor();
    expect(
      (await page.locator('[data-testid="reader"]').textContent())?.length ?? 0,
    ).toBeGreaterThan(200);

    // A PDF on the Reading shelf opens too.
    await page.goto(`${app.origin}/items/p1`);
    // (Its side panels, Collections and links, are not read ahead: only item, text, highlights.)
    await page.locator(".pdf-page canvas").first().waitFor();

    // Nothing kept: an item on another shelf that was never opened says so.
    await page.goto(`${app.origin}/items/s2`);
    await page.getByText(OFFLINE_MESSAGE).first().waitFor();
    app.answer = undefined;
    await context.close();
  });

  it("keeps nothing from the routes that are not on the kept list", async () => {
    app.signIn("u1");
    app.answer = (method, path) =>
      method === "GET" && !keptRoute(path)
        ? { status: 200, body: { results: [], meaning: false, messages: [], next: null } }
        : undefined;
    const { context, page } = await openControlled(app);
    try {
      for (const path of ["/search?q=agent", "/chat"]) {
        await page.goto(`${app.origin}${path}`);
        await page.waitForLoadState("networkidle");
      }
      const box = page.getByRole("searchbox");
      await page.goto(`${app.origin}/search`);
      if (await box.count()) {
        await box.fill("agent undo");
        await box.press("Enter");
        await page.waitForLoadState("networkidle");
      }
      const asked = app.calls.map((c) => c.path);
      expect(asked.some((p) => p.startsWith("/search") || p.startsWith("/chat"))).toBe(true);
      const kept = (await keptPaths(page)).map((line) => line.split(" ")[1] ?? "");
      expect(kept.filter((path) => !keptRoute(path))).toEqual([]);
    } finally {
      app.answer = undefined;
      await context.close();
    }
  });

  it("removes every copy on sign-out, and never shows one user's copies to another", async () => {
    app.signIn("u1");
    const first = await openControlled(app);
    await readAhead(first.page);
    // Signing out.
    const more = first.page.locator(".account-button");
    await more.click();
    await Promise.all([
      first.page.waitForEvent("load"),
      first.page.getByRole("button", { name: "Sign out" }).click(),
    ]);
    await expect.poll(() => keptPaths(first.page)).toEqual([]);
    await first.context.close();

    // A first user's copies, then a second user signs in on the same device.
    app.signIn("u1");
    const second = await openControlled(app);
    await readAhead(second.page);
    app.signIn("u2");
    await second.page.reload();
    await second.page.getByText("Robin").first().waitFor();
    await expect
      .poll(async () => (await keptPaths(second.page)).filter((l) => l.includes("-u1 ")))
      .toEqual([]);
    await second.context.setOffline(true);
    await second.page.reload();
    await second.page.waitForTimeout(1000);
    expect(await second.page.getByText("The bitter lesson, revisited").count()).toBe(0);
    await second.context.close();
  });

  it("forgets the copies when the session ends elsewhere, so offline shows no one's library (#249)", async () => {
    app.signIn("u1");
    const session = await openControlled(app);
    await readAhead(session.page);
    // The session expires: the API answers 401, and the app asks to sign in.
    app.signIn(null);
    await session.page.reload();
    await expect.poll(() => keptPaths(session.page)).toEqual([]);
    // Offline, nothing kept for the old session is served.
    await session.context.setOffline(true);
    await session.page.reload();
    // The app loaded and says it is offline: nothing was served, rather than nothing rendered.
    await expect.poll(() => session.page.getByText(/You are offline/).count()).toBeGreaterThan(0);
    expect(await session.page.getByText("The bitter lesson, revisited").count()).toBe(0);
    await session.context.close();
  });

  it("does not keep an answer that arrives after the session ended (#249)", async () => {
    app.signIn("u1");
    const session = await openControlled(app);
    await readAhead(session.page);
    app.answer = (method, path) =>
      method === "GET" && path === "/shelves"
        ? {
            status: 200,
            body: { reading: 0, reference: 0, stacks: 0, done: 0, all: 0, deleted: 0 },
            delayMs: 2000,
          }
        : undefined;
    try {
      const shelves = `${app.apiUrl}/shelves?late=1`;
      // Asked while signed in; the answer comes after the session has ended.
      await session.page.evaluate((url) => {
        (window as unknown as { late: Promise<unknown> }).late = fetch(url, {
          credentials: "include",
        }).then((r) => r.status);
      }, shelves);
      app.signIn(null);
      await session.page.evaluate(
        (url) => fetch(url, { credentials: "include" }).then((r) => r.status),
        `${app.apiUrl}/me`,
      );
      await expect.poll(() => keptPaths(session.page)).toEqual([]);
      expect(
        await session.page.evaluate(() => (window as unknown as { late: Promise<number> }).late),
      ).toBe(200);
      // Give the worker time to write, were it going to.
      await session.page.waitForTimeout(500);
      expect(await keptPaths(session.page)).toEqual([]);
    } finally {
      app.answer = undefined;
      await session.context.close();
    }
  });

  it("forgets the user in the worker too when sign-out answers 401 (#249)", async () => {
    app.signIn("u1");
    const { context, page } = await openControlled(app);
    try {
      await readAhead(page);
      // The session had already ended: the API answers the sign-out, and everything, with 401.
      app.signIn(null);
      app.answer = (method, path) =>
        method === "POST" && path === "/auth/sign-out"
          ? { status: 401, body: { error: "Sign in" } }
          : undefined;
      await page.locator(".account-button").click();
      await page.getByRole("button", { name: "Sign out" }).click();
      await expect.poll(() => keptPaths(page)).toEqual([]);
      await expect
        .poll(async () => (await cached(page))["library-meta"]?.some((u) => u.endsWith("/user")))
        .toBeFalsy();
    } finally {
      app.answer = undefined;
      await context.close();
    }
  });

  it("keeps a file opened again when its own earlier copy fills the room (#249)", async () => {
    app.signIn("u1");
    const { context, page } = await openControlled(app);
    try {
      await readAhead(page);
      // The kept copy of the PDF says it takes all but a few bytes of the 500 MB.
      const file = `${app.apiUrl}/items/p1/file`;
      await page.evaluate(
        async ({ url, bytes }) => {
          const cache = await caches.open("library-files-u1");
          await cache.put(
            url,
            new Response("old", { headers: { "x-library-bytes": String(bytes) } }),
          );
        },
        { url: file, bytes: FILES_LIMIT - 10 },
      );
      await page.evaluate(
        (url) => fetch(url, { credentials: "include" }).then((r) => r.arrayBuffer()),
        file,
      );
      await expect
        .poll(() =>
          page.evaluate(async (url) => {
            const kept = await (await caches.open("library-files-u1")).match(url);
            return Number(kept?.headers.get("x-library-bytes") ?? 0);
          }, file),
        )
        .toBeLessThan(1024 * 1024);
    } finally {
      await context.close();
    }
  });

  it("does not keep a file whose Content-Length is over the limit (#249)", async () => {
    app.signIn("u1");
    const { context, page } = await openControlled(app);
    try {
      await readAhead(page);
      const file = `${app.apiUrl}/items/p1/file`;
      app.answer = (method, path) =>
        method === "GET" && path === "/items/p1/file"
          ? {
              status: 200,
              body: "",
              headers: {
                "Content-Length": String(FILE_LIMIT + 1),
                "Content-Type": "application/pdf",
              },
            }
          : undefined;
      await page.evaluate(
        (url) =>
          fetch(url)
            .then((r) => r.arrayBuffer())
            .catch(() => null),
        file,
      );
      // A mark is kept in its place, never the file.
      await expect
        .poll(() =>
          page.evaluate(async (url) => {
            const kept = await (await caches.open("library-files-u1")).match(url);
            return kept?.headers.get("x-library-not-kept") ?? null;
          }, file),
        )
        .toBe("1");
    } finally {
      app.answer = undefined;
      await context.close();
    }
  });

  it("keeps a capture's media shown in the page, read with the session (#272)", async () => {
    app.signIn("u1");
    const { context, page } = await openControlled(app);
    try {
      const media = `${app.apiUrl}/highlights/h-capture/media`;
      app.answer = (method, path) =>
        method === "GET" && path === "/highlights/h-capture/media"
          ? { status: 200, body: "picture", headers: { "Content-Type": "image/png" } }
          : undefined;
      // As the reader shows a capture: a plain <img>, a no-cors request to the API.
      await page.evaluate((src) => {
        const img = document.createElement("img");
        img.src = src;
        document.body.append(img);
      }, media);
      await expect
        .poll(() =>
          page.evaluate(async (url) => {
            const kept = await (await caches.open("library-files-u1")).match(url);
            // Kept, and readable: an opaque answer would hold nothing to show offline.
            return kept ? kept.type !== "opaque" && (await kept.text()) === '"picture"' : false;
          }, media),
        )
        .toBe(true);
    } finally {
      app.answer = undefined;
      await context.close();
    }
  });

  it("serves this version's app files before an older version's (#272)", async () => {
    app.signIn("u1");
    const { context, page } = await openControlled(app);
    try {
      // An older version's cache made before this version's, with its own manifest: the order
      // caches.match would look in.
      const name = await page.evaluate(async () => {
        const current = (await caches.keys()).find((key) => key.startsWith("library-shell-"));
        if (!current) throw new Error("no app files kept");
        const shell = await caches.open(current);
        const entries = await Promise.all(
          (await shell.keys()).map(
            async (request) => [request, await shell.match(request)] as const,
          ),
        );
        await caches.delete(current);
        await (await caches.open("library-shell-older")).put(
          "/manifest.webmanifest",
          new Response(JSON.stringify({ name: "Stale" }), {
            headers: { "content-type": "application/manifest+json" },
          }),
        );
        const again = await caches.open(current);
        for (const [request, response] of entries) if (response) await again.put(request, response);
        return current;
      });
      expect(name).toMatch(/^library-shell-/);
      const manifest = await page.evaluate(() =>
        fetch("/manifest.webmanifest").then((r) => r.json() as Promise<{ name?: string }>),
      );
      expect(manifest.name).not.toBe("Stale");
    } finally {
      await page.evaluate(() => caches.delete("library-shell-older")).catch(() => {});
      await context.close();
    }
  });

  it('shows the storage used on "This device", and "Remove offline copies" empties it', async () => {
    app.signIn("u1");
    const { context, page } = await openControlled(app);
    await readAhead(page);
    await page.goto(`${app.origin}/membership?section=device`);
    await page.getByRole("heading", { name: "Offline copies" }).waitFor();
    await expect
      .poll(() => page.locator(".offline-copies p").first().textContent())
      .toMatch(/(KB|MB|GB) kept on this device/);
    await page.getByRole("button", { name: "Remove offline copies" }).click();
    await page
      .getByRole("region", { name: "This device" })
      .getByText("Offline copies removed.")
      .waitFor();
    expect(await keptPaths(page)).toEqual([]);
    // The app itself stays.
    expect(Object.keys(await cached(page)).some((k) => k.startsWith("library-shell-"))).toBe(true);
    await context.close();
  });
});
