/** The demo library's part for this browser: its notifications, its errors and the tools it gives an assistant (WebMCP). */
import type { PushDevice } from "@library/schema";

/** Devices that receive Bulletin notifications (decision 528). */
export const PUSH_DEVICES: PushDevice[] = [
  {
    id: "push-1",
    name: "Safari on iPhone",
    timeZone: "Europe/Brussels",
    endpoint: "https://web.push.apple.com/demo-iphone",
    createdAt: Date.UTC(2026, 11, 11, 9),
    lastPushAt: Date.UTC(2026, 11, 11, 10),
  },
  {
    id: "push-2",
    name: "Chrome on Mac",
    timeZone: "Europe/Brussels",
    endpoint: "https://fcm.googleapis.com/fcm/send/demo-mac",
    createdAt: Date.UTC(2026, 11, 10, 18),
    lastPushAt: null,
  },
];
