/**
 * A push's notification as the service worker shows it (decision 528). Kept apart from `push.ts`
 * so the service worker's bundle takes no window code.
 */

/** A push's notification, read from the Declarative Web Push form the API sends. */
export interface Notice {
  title: string;
  body: string;
  navigate: string;
  badge: number | null;
}

export function readNotice(data: unknown, origin: string): Notice | null {
  const notification = (data as { notification?: Record<string, unknown> } | null)?.notification;
  if (!notification || typeof notification.title !== "string") return null;
  const navigate = typeof notification.navigate === "string" ? notification.navigate : "/";
  let target: URL;
  try {
    target = new URL(navigate, origin);
  } catch {
    target = new URL("/", origin);
  }
  // A push only ever opens the Library itself.
  if (target.origin !== origin) target = new URL("/bulletin", origin);
  const badge = Number(notification.app_badge);
  return {
    title: notification.title,
    body: typeof notification.body === "string" ? notification.body : "",
    navigate: target.href,
    badge: Number.isFinite(badge) && badge >= 0 ? badge : null,
  };
}

interface Badging {
  setAppBadge?: (n?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
}

/** Sets the app badge a push carries, cleared at none; nothing where there is no Badging API. */
export async function applyBadge(scope: Badging, badge: number | null): Promise<void> {
  if (badge === null) return;
  const done = badge > 0 ? scope.setAppBadge?.(badge) : scope.clearAppBadge?.();
  await done?.catch(() => {});
}

interface WindowLike {
  url: string;
  focus(): Promise<{ navigate(url: string): Promise<unknown> }>;
}

/**
 * What a click on a notification does: a window of the app that is open is focused and shows the
 * page, else a new window opens it. Only the Library's own pages are opened.
 */
export async function openFrom(
  clients: {
    matchAll(options: {
      type: "window";
      includeUncontrolled: boolean;
    }): Promise<readonly WindowLike[]>;
    openWindow(url: string): Promise<unknown>;
  },
  navigate: unknown,
  origin: string,
): Promise<void> {
  let target: URL;
  try {
    target = new URL(typeof navigate === "string" ? navigate : "/bulletin", origin);
  } catch {
    target = new URL("/bulletin", origin);
  }
  if (target.origin !== origin) target = new URL("/bulletin", origin);
  const windows = await clients.matchAll({ type: "window", includeUncontrolled: true });
  const open = windows.find((client) => new URL(client.url).origin === origin);
  if (open) {
    const focused = await open.focus();
    await focused.navigate(target.href).catch(() => null);
    return;
  }
  await clients.openWindow(target.href);
}
