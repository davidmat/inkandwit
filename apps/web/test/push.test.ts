// @vitest-environment node
/**
 * Pushes in Chromium (epic #131, part 6; decision 528): the built app's service worker shows a
 * Declarative Web Push sent over Chrome DevTools Protocol, and "This device" lists the devices
 * that receive notifications. Subscribing needs a real push service, so the subscription itself
 * is one of the checks on the owner's devices.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type BuiltApp, openControlled, startBuiltApp } from "./built-app";

vi.setConfig({ testTimeout: 90_000 });

let app: BuiltApp;

/** The service worker's scope as the test uses it: what it shows, and how many it has shown. */
interface Showing {
  shown: number;
  registration: {
    showNotification(title: string, options?: NotificationOptions): Promise<void>;
  };
}

beforeAll(async () => {
  app = await startBuiltApp({ main: {} }, { fullChromium: true });
}, 180_000);

afterAll(async () => {
  await app?.close();
});

describe("push notifications", () => {
  it("shows a pushed Bulletin notification from the service worker", async () => {
    app.signIn("u1");
    const { context, page } = await openControlled(app, "/");
    try {
      await context.grantPermissions(["notifications"], { origin: app.origin });
      const cdp = await context.newCDPSession(page);
      const ids: string[] = [];
      cdp.on("ServiceWorker.workerRegistrationUpdated", (event) => {
        for (const r of event.registrations)
          if (r.scopeURL.startsWith(app.origin) && !r.isDeleted) ids.push(r.registrationId);
      });
      await cdp.send("ServiceWorker.enable");
      await expect.poll(() => ids.length).toBeGreaterThan(0);
      // Chrome lines its store of notifications up with the screen each time they are listed,
      // and drops one that is stored and not yet on screen: a list asked for while the worker is
      // showing a notification loses it for good (five of fifteen, with lists asked for all the
      // while; none of forty once the worker had shown it). Delivering a push answers before the
      // worker has handled it, so the test counts what the worker has finished showing and lists
      // only after that.
      const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
      const shown = () => worker.evaluate(() => (self as unknown as Showing).shown);
      await worker.evaluate(() => {
        const scope = self as unknown as Showing;
        const show = scope.registration.showNotification.bind(scope.registration);
        scope.shown = 0;
        scope.registration.showNotification = async (title, options) => {
          await show(title, options);
          scope.shown += 1;
        };
      });
      await cdp.send("ServiceWorker.deliverPushMessage", {
        origin: app.origin,
        registrationId: ids[0] as string,
        data: JSON.stringify({
          web_push: 8030,
          notification: {
            title: "Two new cards on the Bulletin",
            body: "A link between two highlights",
            navigate: `${app.origin}/bulletin`,
            app_badge: "2",
          },
        }),
      });
      await expect.poll(shown, { timeout: 15_000 }).toBe(1);
      expect(
        await page.evaluate(async () => {
          const registration = await navigator.serviceWorker.ready;
          return (await registration.getNotifications()).map((n) => ({
            title: n.title,
            body: n.body,
            navigate: (n.data as { navigate?: string }).navigate,
          }));
        }),
      ).toEqual([
        {
          title: "Two new cards on the Bulletin",
          body: "A link between two highlights",
          navigate: `${app.origin}/bulletin`,
        },
      ]);
    } finally {
      await context.close();
    }
  });

  it("lists the devices that receive notifications in This device", async () => {
    app.signIn("u1");
    const { context, page } = await openControlled(app, "/membership?section=device");
    try {
      const list = page.getByRole("list", { name: "Devices that receive notifications" });
      await list.getByText("Safari on iPhone").waitFor();
      await list.getByRole("button", { name: "Send a test" }).first().click();
      await page
        .getByRole("region", { name: "This device" })
        .getByText("A test was sent to Safari on iPhone.")
        .waitFor();
      expect(
        app.calls.some((c) => c.method === "POST" && c.path === "/push/devices/push-1/test"),
      ).toBe(true);
      await expect(
        page.getByRole("checkbox", { name: "Notify me on this device" }).isChecked(),
      ).resolves.toBe(false);
    } finally {
      await context.close();
    }
  });
});
