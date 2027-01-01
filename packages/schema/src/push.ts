/**
 * Push notifications for the Bulletin (epic #131 part 6, decisions 489 and 490): the devices that
 * receive them, one per browser that turned the Membership setting on.
 */
import { z } from "zod";

/** The push services of Chrome, Edge, Firefox and Safari: the API posts to nothing else. */
const PUSH_HOSTS =
  /^(fcm\.googleapis\.com|[a-z0-9-]+\.push\.apple\.com|[a-z0-9.-]+\.push\.services\.mozilla\.com|[a-z0-9-]+\.notify\.windows\.com)$/;

export function isPushService(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    return (
      url.protocol === "https:" &&
      !url.port &&
      PUSH_HOSTS.test(url.hostname) &&
      // Apple's service for apps takes no browser's push.
      !/^api\./.test(url.hostname)
    );
  } catch {
    return false;
  }
}

/**
 * An iPhone app's device at Apple's own service (decision 1116): `api.sandbox.push.apple.com` for
 * an app put on a phone from Xcode, `api.push.apple.com` for one from TestFlight or the App Store.
 */
const APP_SERVICES = {
  production: "https://api.push.apple.com/3/device/",
  sandbox: "https://api.sandbox.push.apple.com/3/device/",
} as const;

export function isAppDevice(endpoint: string): boolean {
  return Object.values(APP_SERVICES).some((service) => endpoint.startsWith(service));
}

export function appEndpoint({ token, service }: Pick<NewPushApp, "token" | "service">): string {
  return `${APP_SERVICES[service]}${token}`;
}

/**
 * The VAPID public key a browser subscribes with, null where pushes to browsers are not set up;
 * and whether pushes to the iPhone app are.
 */
export const PushKey = z.object({ publicKey: z.string().nullable(), apps: z.boolean() });
export type PushKey = z.infer<typeof PushKey>;

/** Body of `POST /push/devices`: the browser's subscription, its time zone and a name. */
export const NewPushDevice = z.object({
  endpoint: z.url().refine(isPushService, "the endpoint must be a browser's push service"),
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
  /** An IANA time zone, such as `Europe/Brussels`, for the quiet hours. */
  timeZone: z.string().min(1).max(64),
  /** What the device is called in "This device", such as "Safari on iPhone". */
  name: z.string().trim().min(1).max(80),
});
export type NewPushDevice = z.infer<typeof NewPushDevice>;

/** Body of `POST /push/apps`: the token Apple gave the app on this phone, and which service. */
export const NewPushApp = z.object({
  token: z
    .string()
    .regex(/^[0-9a-fA-F]{32,200}$/, "the token must be hexadecimal")
    .transform((token) => token.toLowerCase()),
  service: z.enum(["production", "sandbox"]),
  timeZone: z.string().min(1).max(64),
  /** What the device is called in "This device", such as "The app on iPhone". */
  name: z.string().trim().min(1).max(80),
});
export type NewPushApp = z.infer<typeof NewPushApp>;

export const PushDevice = z.object({
  id: z.string(),
  name: z.string(),
  timeZone: z.string(),
  /** The subscription's address, so a browser can tell its own device in the list. */
  endpoint: z.string(),
  createdAt: z.number(),
  lastPushAt: z.number().nullable(),
});
export type PushDevice = z.infer<typeof PushDevice>;

/** The most devices an account keeps for notifications, browsers and phones together. */
export const PUSH_DEVICES_MAX = 20;

export const PushDeviceList = z.object({ devices: z.array(PushDevice) });
export type PushDeviceList = z.infer<typeof PushDeviceList>;

/** What "Send a test" got from the push service: delivered, or why not. */
export const PushTest = z.object({ delivered: z.boolean(), status: z.number() });
export type PushTest = z.infer<typeof PushTest>;
