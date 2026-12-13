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
    return url.protocol === "https:" && !url.port && PUSH_HOSTS.test(url.hostname);
  } catch {
    return false;
  }
}

/** The VAPID public key a browser subscribes with; null where pushes are not set up. */
export const PushKey = z.object({ publicKey: z.string().nullable() });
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

export const PushDeviceList = z.object({ devices: z.array(PushDevice) });
export type PushDeviceList = z.infer<typeof PushDeviceList>;

/** What "Send a test" got from the push service: delivered, or why not. */
export const PushTest = z.object({ delivered: z.boolean(), status: z.number() });
export type PushTest = z.infer<typeof PushTest>;
