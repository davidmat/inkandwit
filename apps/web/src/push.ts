/**
 * Push notifications for the Bulletin and the app badge (epic #131 part 6, decisions 489, 490 and
 * 528). The setting lives in Membership's "This device"; this module subscribes and unsubscribes
 * the browser, names the device, and reads what the service worker is sent. The API decides when
 * a push goes out (at most one a day, never at night), so nothing here schedules anything.
 */
import type { PushDevice } from "@library/schema";
import type { Api } from "./api";

export { type Notice, readNotice } from "./push-notice";

/** What this browser can do with pushes. */
export type PushSupport =
  | "supported"
  /** Safari on iPhone or iPad in a tab: pushes work only in the app added to the Home Screen. */
  | "home-screen-only"
  | "unsupported";

export function pushSupport(
  scope: {
    navigator?: Navigator;
    PushManager?: unknown;
    Notification?: unknown;
  } = globalThis as never,
  standalone = false,
): PushSupport {
  const ua = scope.navigator?.userAgent ?? "";
  const iOS = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && hasTouch(scope.navigator));
  if (iOS && !standalone) return "home-screen-only";
  if (!scope.navigator || !("serviceWorker" in scope.navigator)) return "unsupported";
  if (!scope.PushManager || !scope.Notification) return "unsupported";
  return "supported";
}

function hasTouch(navigator: Navigator | undefined) {
  return (navigator?.maxTouchPoints ?? 0) > 1;
}

/** What the device is called in the list: the browser and the system, such as "Safari on iPhone". */
export function deviceName(ua: string): string {
  const system = /iPhone/.test(ua)
    ? "iPhone"
    : /iPad/.test(ua)
      ? "iPad"
      : /Android/.test(ua)
        ? "Android"
        : /Mac OS X|Macintosh/.test(ua)
          ? "Mac"
          : /Windows/.test(ua)
            ? "Windows"
            : /Linux/.test(ua)
              ? "Linux"
              : "this device";
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /Firefox\//.test(ua)
      ? "Firefox"
      : /Chrome\/|CriOS\//.test(ua)
        ? "Chrome"
        : /Safari\//.test(ua)
          ? "Safari"
          : "The Library";
  return `${browser} on ${system}`;
}

/** The VAPID public key (base64url) as the bytes `pushManager.subscribe` takes. */
export function keyBytes(key: string): Uint8Array<ArrayBuffer> {
  const base64 = key.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function registration(): Promise<ServiceWorkerRegistration> {
  return navigator.serviceWorker.ready;
}

/** This browser's subscription, when it has one. */
export async function currentSubscription(): Promise<PushSubscription | null> {
  // Asked as if installed: in Safari's tab an iPhone can have no subscription, and in the Home
  // Screen app it must find its own, so the "home-screen-only" answer must not hide it (#270).
  if (pushSupport(globalThis as never, true) !== "supported") return null;
  const found = await navigator.serviceWorker.getRegistration();
  return (await found?.pushManager.getSubscription()) ?? null;
}

/** Whether this browser refuses the app's notifications, so that no page can ask again. */
export const pushBlocked = (): boolean =>
  (globalThis as { Notification?: { permission?: string } }).Notification?.permission === "denied";

export type TurnOn =
  | { state: "on"; device: PushDevice }
  | { state: "denied" }
  /** The browser's question was closed without an answer: nothing is blocked. */
  | { state: "dismissed" }
  | { state: "not-set-up" };

/**
 * Asks for permission, subscribes this browser with the API's key and stores the device. Called
 * from the setting's click, so the browser shows its permission prompt.
 */
export async function turnOn(api: Pick<Api, "pushKey" | "addPushDevice">): Promise<TurnOn> {
  const permission = await (
    globalThis as unknown as { Notification: { requestPermission(): Promise<string> } }
  ).Notification.requestPermission();
  if (permission !== "granted") return { state: permission === "denied" ? "denied" : "dismissed" };
  const { publicKey } = await api.pushKey();
  if (!publicKey) return { state: "not-set-up" };
  const worker = await registration();
  const subscription =
    (await worker.pushManager.getSubscription()) ??
    (await worker.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: keyBytes(publicKey),
    }));
  const keys = subscription.toJSON().keys ?? {};
  const device = await api.addPushDevice({
    endpoint: subscription.endpoint,
    keys: { p256dh: keys.p256dh ?? "", auth: keys.auth ?? "" },
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    name: deviceName(navigator.userAgent),
  });
  return { state: "on", device };
}

/** Stops pushes to this browser: the device is removed and the subscription ended. */
export async function turnOff(
  api: Pick<Api, "removePushDevice">,
  devices: PushDevice[],
): Promise<void> {
  const subscription = await currentSubscription();
  if (!subscription) return;
  const mine = devices.find((device) => device.endpoint === subscription.endpoint);
  if (mine) await api.removePushDevice(mine.id);
  await subscription.unsubscribe();
}

/** Ends this browser's push subscription and clears the badge (at sign-out, once confirmed). */
export async function endThisSubscription(
  subscription: Pick<PushSubscription, "unsubscribe"> | null,
  scope?: Parameters<typeof setBadge>[1],
): Promise<void> {
  setBadge(0, scope);
  await subscription?.unsubscribe().catch(() => false);
}

/**
 * Removes this browser's device from the account, while the session still allows it. Returns the
 * device it removed, so a sign-out that then fails can add it again (`restoreThisDevice`).
 */
export async function removeThisDevice(
  api: Pick<Api, "pushDevices" | "removePushDevice">,
  subscription: Pick<PushSubscription, "endpoint"> | null,
): Promise<PushDevice | null> {
  if (!subscription) return null;
  try {
    const { devices } = await api.pushDevices();
    const mine = devices.find((device) => device.endpoint === subscription.endpoint);
    if (!mine) return null;
    await api.removePushDevice(mine.id);
    return mine;
  } catch {
    // Offline, or the session is gone: the push service will report the subscription ended.
    return null;
  }
}

/** Adds a removed device again, as a new device with the same subscription, name and time zone. */
export async function restoreThisDevice(
  api: Pick<Api, "addPushDevice">,
  subscription: Pick<PushSubscription, "endpoint" | "toJSON"> | null,
  device: PushDevice | null,
): Promise<void> {
  if (!subscription || !device) return;
  const keys = subscription.toJSON().keys ?? {};
  // Without its keys a device could never read a push: it is left for the owner to turn on again.
  if (!keys.p256dh || !keys.auth) return;
  await api.addPushDevice({
    endpoint: subscription.endpoint,
    keys: { p256dh: keys.p256dh, auth: keys.auth },
    timeZone: device.timeZone,
    name: device.name,
  });
}

/**
 * The app badge: the number of new Bulletin cards, cleared at none (decision 491). Browsers
 * without the Badging API, or that refuse it outside the installed app, are left alone.
 */
export function setBadge(
  count: number,
  scope: {
    setAppBadge?: (n?: number) => Promise<void>;
    clearAppBadge?: () => Promise<void>;
  } = globalThis.navigator as never,
): void {
  if (!scope?.setAppBadge || !scope.clearAppBadge) return;
  const done = count > 0 ? scope.setAppBadge(count) : scope.clearAppBadge();
  done.catch(() => {});
}
