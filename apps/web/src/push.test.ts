import { describe, expect, it, vi } from "vitest";
import {
  currentSubscription,
  deviceName,
  endThisSubscription,
  keyBytes,
  pushSupport,
  readNotice,
  removeThisDevice,
  restoreThisDevice,
  setBadge,
} from "./push";
import { applyBadge, openFrom } from "./push-notice";

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Mobile/15E148 Safari/604.1";
const MAC_CHROME =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";

describe("push notifications in the app (decision 528)", () => {
  it("names the device by its browser and system", () => {
    expect(deviceName(IPHONE)).toBe("Safari on iPhone");
    expect(deviceName(MAC_CHROME)).toBe("Chrome on Mac");
  });

  it("sends Safari on iPhone to the installed app, and tells what cannot push", () => {
    const iphone = { navigator: { userAgent: IPHONE, serviceWorker: {} } as never };
    expect(pushSupport({ ...iphone, PushManager: {}, Notification: {} }, false)).toBe(
      "home-screen-only",
    );
    expect(pushSupport({ ...iphone, PushManager: {}, Notification: {} }, true)).toBe("supported");
    const chrome = { navigator: { userAgent: MAC_CHROME, serviceWorker: {} } as never };
    expect(pushSupport({ ...chrome, PushManager: {}, Notification: {} })).toBe("supported");
    expect(pushSupport({ ...chrome })).toBe("unsupported");
  });

  it("reads the VAPID key from base64url", () => {
    expect([...keyBytes("AQID_-8")]).toEqual([1, 2, 3, 255, 239]);
  });

  it("sets the app badge to the new cards and clears it at none", () => {
    const scope = { setAppBadge: vi.fn(async () => {}), clearAppBadge: vi.fn(async () => {}) };
    setBadge(3, scope);
    setBadge(0, scope);
    expect(scope.setAppBadge).toHaveBeenCalledWith(3);
    expect(scope.clearAppBadge).toHaveBeenCalledTimes(1);
    expect(() => setBadge(2, {})).not.toThrow();
  });

  it("at sign-out, removes this browser's device, ends its subscription and clears the badge", async () => {
    const device = (id: string, endpoint: string) => ({
      id,
      endpoint,
      name: "Chrome on Mac",
      timeZone: "UTC",
      createdAt: 1,
      lastPushAt: null,
    });
    const api = {
      pushDevices: vi.fn(async () => ({
        devices: [
          device("other", "https://fcm.googleapis.com/b"),
          device("mine", "https://fcm.googleapis.com/a"),
        ],
      })),
      removePushDevice: vi.fn(async () => {}),
    };
    const subscription = {
      endpoint: "https://fcm.googleapis.com/a",
      unsubscribe: vi.fn(async () => true),
    };
    const scope = { setAppBadge: vi.fn(async () => {}), clearAppBadge: vi.fn(async () => {}) };
    await removeThisDevice(api, subscription);
    await endThisSubscription(subscription, scope);
    expect(api.removePushDevice).toHaveBeenCalledWith("mine");
    expect(api.removePushDevice).toHaveBeenCalledTimes(1);
    expect(subscription.unsubscribe).toHaveBeenCalled();
    expect(scope.clearAppBadge).toHaveBeenCalled();

    // Offline: the subscription still ends.
    const offline = {
      pushDevices: vi.fn(async () => Promise.reject(new Error("offline"))),
      removePushDevice: vi.fn(),
    };
    const again = {
      endpoint: "https://fcm.googleapis.com/a",
      unsubscribe: vi.fn(async () => true),
    };
    await removeThisDevice(offline, again);
    await endThisSubscription(again, scope);
    expect(again.unsubscribe).toHaveBeenCalled();
  });

  it("puts a removed device back as it was when the sign-out fails (#249)", async () => {
    const mine = {
      id: "mine",
      name: "Chrome on macOS",
      timeZone: "Europe/Amsterdam",
      endpoint: "https://fcm.googleapis.com/a",
      createdAt: 1,
      lastPushAt: null,
    };
    const api = {
      pushDevices: vi.fn(async () => ({ devices: [mine] })),
      removePushDevice: vi.fn(async () => {}),
      addPushDevice: vi.fn(async () => mine),
    };
    const subscription = {
      endpoint: "https://fcm.googleapis.com/a",
      toJSON: () => ({ keys: { p256dh: "p", auth: "a" } }),
    };
    const removed = await removeThisDevice(api, subscription);
    expect(removed).toEqual(mine);
    await restoreThisDevice(api, subscription as never, removed);
    expect(api.addPushDevice).toHaveBeenCalledWith({
      endpoint: "https://fcm.googleapis.com/a",
      keys: { p256dh: "p", auth: "a" },
      timeZone: mine.timeZone,
      name: mine.name,
    });
  });

  it("finds this iPhone's subscription in the Home Screen app (#270)", async () => {
    const subscription = { endpoint: "https://web.push.apple.com/a" };
    vi.stubGlobal("navigator", {
      userAgent: IPHONE,
      serviceWorker: {
        getRegistration: async () => ({
          pushManager: { getSubscription: async () => subscription },
        }),
      },
    });
    vi.stubGlobal("PushManager", class {});
    vi.stubGlobal("Notification", class {});
    try {
      expect(await currentSubscription()).toBe(subscription);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("reads a Declarative Web Push and opens only the Library", () => {
    const origin = "https://library.example";
    const push = (navigate: string) => ({
      web_push: 8030,
      notification: { title: "New on the Bulletin", body: "Two cards", navigate, app_badge: "2" },
    });
    expect(readNotice(push(`${origin}/bulletin`), origin)).toEqual({
      title: "New on the Bulletin",
      body: "Two cards",
      navigate: `${origin}/bulletin`,
      badge: 2,
    });
    expect(readNotice(push("https://elsewhere.example/x"), origin)?.navigate).toBe(
      `${origin}/bulletin`,
    );
    expect(readNotice({ nothing: true }, origin)).toBeNull();
  });

  it("sets the badge a push carries, and clears it at none", async () => {
    const scope = { setAppBadge: vi.fn(async () => {}), clearAppBadge: vi.fn(async () => {}) };
    await applyBadge(scope, 4);
    await applyBadge(scope, 0);
    await applyBadge(scope, null);
    expect(scope.setAppBadge).toHaveBeenCalledWith(4);
    expect(scope.clearAppBadge).toHaveBeenCalledTimes(1);
  });

  it("opens the Bulletin on a click: in the open window, else in a new one", async () => {
    const origin = "https://library.example";
    const navigate = vi.fn(async () => {});
    const focus = vi.fn(async () => ({ navigate }));
    const openWindow = vi.fn(async () => null);
    const open = {
      matchAll: async () => [
        { url: "https://elsewhere.example/", focus },
        { url: `${origin}/library`, focus },
      ],
      openWindow,
    };
    await openFrom(open, `${origin}/bulletin`, origin);
    expect(focus).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith(`${origin}/bulletin`);
    expect(openWindow).not.toHaveBeenCalled();

    const none = { matchAll: async () => [], openWindow };
    await openFrom(none, "https://elsewhere.example/phish", origin);
    expect(openWindow).toHaveBeenCalledWith(`${origin}/bulletin`);
  });
});
