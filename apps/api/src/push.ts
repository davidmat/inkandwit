/**
 * Push notifications for the Bulletin (epic #131 part 6; decisions 489, 490 and 528). A browser
 * turned on in Membership's "This device" stores its subscription here, and pushes go out while
 * the account's "At most one push notification a day" is on; the cron step `push` sends a
 * user at most one push a day, when a card is newer than the last push, outside 22:00 to 08:00
 * in each device's time zone. The push is the newest card, with how many more, and the badge. The
 * iPhone app is a device like a browser, reached through Apple's service, which can read what goes
 * through it: its push says how many new cards there are and none of their words (decision 1116).
 */
import {
  appEndpoint,
  isAppDevice,
  NewPushApp,
  NewPushDevice,
  PUSH_DEVICES_MAX,
  type PushDevice,
  type PushKey,
  type PushTest,
} from "@library/schema";
import { Hono } from "hono";
import { type AppleKey, appleKey, sendToApp } from "./apple-push";
import type { AppEnv } from "./auth";
import { registerOf } from "./store/database";
import { newId, now } from "./util";
import { type Notice, sendPush, type VapidKey, vapidKey } from "./web-push";

export const PUSH_EVERY_MS = 24 * 3600_000;
/** Quiet hours in the device's own time: no push from 22:00 to 08:00. */
export const QUIET_FROM = 22;
export const QUIET_UNTIL = 8;

type Send = (request: Request) => Promise<Response>;
let pushService: Send = (request) => fetch(request);
/** Tests answer pushes with a stand-in push service. */
export function usePushService(send: Send | null) {
  pushService = send ?? ((request) => fetch(request));
}

const keys = new Map<string, Promise<VapidKey | null>>();
/** The VAPID key, or null where none is set or the secret cannot be read (then: not set up). */
export function key(env: Env): Promise<VapidKey | null> {
  if (!env.VAPID_KEY) return Promise.resolve(null);
  let found = keys.get(env.VAPID_KEY);
  if (!found) {
    found = vapidKey(env.VAPID_KEY).catch((error: unknown) => {
      console.error("VAPID_KEY is not a usable key; pushes are off", error);
      return null;
    });
    keys.set(env.VAPID_KEY, found);
  }
  return found;
}

const appleKeys = new Map<string, Promise<AppleKey | null>>();
/** Apple's key, or null where it is not whole or cannot be read (then: not set up). */
export function appKey(env: Env): Promise<AppleKey | null> {
  const { APPLE_PUSH_KEY: file, APPLE_PUSH_KEY_ID: id, APPLE_TEAM_ID: team } = env;
  if (!file || !id || !team) return Promise.resolve(null);
  const name = `${team}.${id}.${file}`;
  let found = appleKeys.get(name);
  if (!found) {
    found = appleKey(file, id, team).catch((error: unknown) => {
      console.error("APPLE_PUSH_KEY is not a usable key; the app's pushes are off", error);
      return null;
    });
    appleKeys.set(name, found);
  }
  return found;
}

/** What each kind of device is reached with. */
interface Services {
  browsers: VapidKey | null;
  apps: AppleKey | null;
}
const services = async (env: Env): Promise<Services> => ({
  browsers: await key(env),
  apps: await appKey(env),
});
const reachable = (keys: Services, row: DeviceRow) =>
  (isAppDevice(row.endpoint) ? keys.apps : keys.browsers) !== null;

interface DeviceRow {
  id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  time_zone: string;
  name: string;
  created_at: number;
  last_push_at: number | null;
}

const device = (row: DeviceRow): PushDevice => ({
  id: row.id,
  name: row.name,
  timeZone: row.time_zone,
  endpoint: row.endpoint,
  createdAt: row.created_at,
  lastPushAt: row.last_push_at,
});

/** The hour of the day at `at` in a time zone (UTC when the zone is unknown). */
export function localHour(timeZone: string, at: number): number {
  const format = (zone: string) =>
    Number(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: zone,
        hour: "numeric",
        hourCycle: "h23",
      }).format(at),
    );
  try {
    return format(timeZone);
  } catch {
    return format("UTC");
  }
}

export const quiet = (timeZone: string, at: number) => {
  const hour = localHour(timeZone, at);
  return hour >= QUIET_FROM || hour < QUIET_UNTIL;
};

/** When the quiet hours of a device in this time zone are over: the first full hour it is awake. */
export function wakes(timeZone: string, at: number): number {
  let hour = at - (at % HOUR_MS) + HOUR_MS;
  for (let ahead = 0; ahead < 24 && quiet(timeZone, hour); ahead++) hour += HOUR_MS;
  return hour;
}

const HOUR_MS = 3600_000;

/** A card's first line, without Markdown marks, short enough for a notification. */
export function cardTitle(body: string): string {
  const line =
    body
      .split("\n")
      .map((l) =>
        // Only Markdown's own marks go: a heading or quote mark at the start, links, code and
        // paired emphasis; an underscore in a file name or a ">" in the text stay.
        l
          .replace(/^\s*(?:(?:#+|>)\s*)+/, "")
          .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
          .replace(/`([^`]*)`/g, "$1")
          .replace(/(\*\*|\*)(\S(?:.*?\S)?)\1/g, "$2")
          .replace(/(^|[^\w])(__|_)(\S(?:.*?\S)?)\2(?=[^\w]|$)/g, "$1$3")
          .trim(),
      )
      .find(Boolean) ?? "The Librarian has something for you";
  return line.length > 120 ? `${line.slice(0, 117).trimEnd()}…` : line;
}

async function deliver(
  env: Env,
  row: DeviceRow,
  { notice, forApp }: { notice: Notice; forApp: Notice },
  keys: Services,
  { record = true } = {},
): Promise<number> {
  let status = 0;
  if (isAppDevice(row.endpoint)) {
    if (keys.apps) {
      status = await sendToApp(row.endpoint, forApp, keys.apps, env.APPLE_APP, pushService);
    }
  } else if (keys.browsers) {
    status = await sendPush(
      { endpoint: row.endpoint, p256dh: row.p256dh, auth: row.auth },
      notice,
      keys.browsers,
      env.WEB_ORIGIN,
      pushService,
    );
  }
  if (status === 404 || status === 410) {
    // The browser unsubscribed, the subscription expired or the app was deleted: it will not take
    // another.
    await registerOf(env.DB).prepare("DELETE FROM push_devices WHERE id = ?").bind(row.id).run();
  } else if (record && status >= 200 && status < 300) {
    // Only a Bulletin push is "last notified"; "Send a test" is not.
    await registerOf(env.DB)
      .prepare("UPDATE push_devices SET last_push_at = ? WHERE id = ?")
      .bind(now(), row.id)
      .run();
  }
  return status;
}

/** The cron step `push`: one push per user at most every 24 hours (decision 490). */
export async function sendDuePushes(env: Env, at = now()): Promise<Record<string, number>> {
  const keys = await services(env);
  if (!keys.browsers && !keys.apps) return { sent: 0, gone: 0 };
  // The accounts with a device, of the register alone. A member whose library is in a store is
  // told by the store (`memberPush`, decision 1150).
  const { results: users } = await env.DB.prepare(
    `SELECT DISTINCT d.user_id AS id FROM push_devices d
     WHERE EXISTS (SELECT 1 FROM users u WHERE u.id = d.user_id AND u.paused_at IS NULL
       AND u.store = 'shared')`,
  ).all<{ id: string }>();
  let sent = 0;
  let gone = 0;
  for (const { id } of users) {
    const told = await pushFor(env, env.DB, id, keys, at);
    sent += told.sent;
    gone += told.gone;
  }
  return { sent, gone };
}

/**
 * A store's part of the step `push`: tells its member of a new card, and answers when to try
 * again, or null when nothing waits to be told.
 */
export async function memberPush(env: Env, id: string, at = now()): Promise<number | null> {
  const keys = await services(env);
  if (!keys.browsers && !keys.apps) return null;
  return (await pushFor(env, env.DB, id, keys, at)).again;
}

/**
 * How soon a push no device took is tried again by a store: an hour, not the schedule's step, so
 * a push service that is down wakes a store a few times and not all night. It ends with the card,
 * which fades after a week.
 */
const PUSH_AGAIN_MS = HOUR_MS;

/**
 * One member's push, when one is due: the cards and the member's wish are read from `library`,
 * the devices and the day's claim from the register. `again` is when a card that was not told of
 * can be (tomorrow while no device can be reached, when the first device's quiet hours end, an hour after no device was reached, a day
 * after the last push), or null.
 */
async function pushFor(
  env: Env,
  library: D1Database,
  id: string,
  keys: Awaited<ReturnType<typeof services>>,
  at: number,
): Promise<{ sent: number; gone: number; again: number | null }> {
  const register = registerOf(library);
  const none = { sent: 0, gone: 0, again: null };
  const wants = await library
    .prepare(
      `SELECT 1 FROM memberships WHERE user_id = ?
         AND json_extract(settings, '$.pushNotifications') = 1`,
    )
    .bind(id)
    .first();
  if (!wants) return none;
  const newest = await library
    .prepare(
      // The same cards as the sidebar's number: new ones, not the changes card (decision 528).
      `SELECT body, created_at, (SELECT COUNT(*) FROM cards WHERE user_id = ?1 AND state = 'new' AND kind != 'changes' AND deleted_at IS NULL) AS count
       FROM cards WHERE user_id = ?1 AND state = 'new' AND kind != 'changes' AND deleted_at IS NULL
       ORDER BY created_at DESC LIMIT 1`,
    )
    .bind(id)
    .first<{ body: string; created_at: number; count: number }>();
  if (!newest) return none;
  const { results: devices } = await register
    .prepare("SELECT * FROM push_devices WHERE user_id = ?")
    .bind(id)
    .all<DeviceRow>();
  const reach = devices.filter((d) => reachable(keys, d));
  // No device yet, or none that can be reached: one may be added while the card is still new.
  // Adding it is the register's and wakes no store, so a store looks once a day while the card
  // stands (a week at most).
  if (!reach.length) return { ...none, again: at + PUSH_EVERY_MS };
  // The claim is one conditional write, so a second run (or the cron beside "Run now") finds
  // the day's push taken and sends nothing.
  await register.prepare("INSERT OR IGNORE INTO push_sends (user_id) VALUES (?)").bind(id).run();
  const before = await register
    .prepare("SELECT last_push_at, last_card_at FROM push_sends WHERE user_id = ?")
    .bind(id)
    .first<{ last_push_at: number | null; last_card_at: number | null }>();
  // Told of this card already: nothing waits.
  if (before?.last_card_at != null && before.last_card_at >= newest.created_at) return none;
  const awake = reach.filter((d) => !quiet(d.time_zone, at));
  // Every device is asleep: the first of them to wake is told then, and no look before that.
  if (!awake.length)
    return { ...none, again: Math.min(...reach.map((d) => wakes(d.time_zone, at))) };
  const claim = await register
    .prepare(
      `UPDATE push_sends SET last_push_at = ?1, last_card_at = ?2
       WHERE user_id = ?3 AND (last_push_at IS NULL OR last_push_at <= ?4)
         AND (last_card_at IS NULL OR last_card_at < ?2)`,
    )
    .bind(at, newest.created_at, id, at - PUSH_EVERY_MS)
    .run();
  if (claim.meta.changes !== 1)
    // The day's push was sent for an older card: this one is told of when the day is over.
    return {
      ...none,
      again: before?.last_push_at != null ? before.last_push_at + PUSH_EVERY_MS : null,
    };
  const others = newest.count - 1;
  const notice: Notice = {
    title: cardTitle(newest.body),
    body:
      others > 0
        ? `and ${others} more ${others === 1 ? "card" : "cards"} on the Bulletin`
        : "On the Bulletin",
    navigate: `${env.WEB_ORIGIN}/bulletin`,
    badge: newest.count,
  };
  const forApp: Notice = {
    title: "The Librarian has something for you",
    body: `${newest.count} new ${newest.count === 1 ? "card" : "cards"} on the Bulletin`,
    navigate: notice.navigate,
    badge: newest.count,
  };
  let sent = 0;
  let gone = 0;
  for (const row of awake) {
    const status = await deliver(env, row, { notice, forApp }, keys).catch(() => 0);
    if (status === 404 || status === 410) gone++;
    else if (status >= 200 && status < 300) sent++;
  }
  if (sent) return { sent, gone, again: null };
  // No device took it (a 5xx, a 429, the network, a bad key): give the day's push back, so
  // the next run tries again with the same card.
  await register
    .prepare(
      `UPDATE push_sends SET last_push_at = ?1, last_card_at = ?2
       WHERE user_id = ?3 AND last_push_at = ?4`,
    )
    .bind(before?.last_push_at ?? null, before?.last_card_at ?? null, id, at)
    .run();
  return { sent, gone, again: at + PUSH_AGAIN_MS };
}

export const push = new Hono<AppEnv>();

const NOT_SET_UP = "Push notifications are not set up here.";

push.get("/key", async (c) => {
  const { browsers, apps } = await services(c.env);
  return c.json({ publicKey: browsers?.publicKey ?? null, apps: !!apps } satisfies PushKey);
});

push.get("/devices", async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT * FROM push_devices WHERE user_id = ? ORDER BY created_at",
  )
    .bind(c.var.userId)
    .all<DeviceRow>();
  return c.json({ devices: results.map(device) });
});

push.post("/devices", async (c) => {
  const body = NewPushDevice.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const { endpoint, keys, timeZone, name } = body.data;
  const kept = await keepDevice(c.env, c.var.userId, {
    endpoint,
    ...keys,
    time_zone: timeZone,
    name,
  });
  return kept ? c.json(kept, 201) : c.json({ error: DEVICES_FULL }, 409);
});

push.post("/apps", async (c) => {
  const body = NewPushApp.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const { timeZone, name } = body.data;
  // Apple's service takes no key of the device's.
  const row = { endpoint: appEndpoint(body.data), p256dh: "", auth: "", time_zone: timeZone, name };
  const kept = await keepDevice(c.env, c.var.userId, row);
  return kept ? c.json(kept, 201) : c.json({ error: DEVICES_FULL }, 409);
});

const DEVICES_FULL = `An account keeps ${PUSH_DEVICES_MAX} devices for notifications at most. Remove one under This device in Membership first.`;

/** Keeps the device, or answers null when the account has no room for one more. */
async function keepDevice(
  env: Env,
  userId: string,
  given: Pick<DeviceRow, "endpoint" | "p256dh" | "auth" | "time_zone" | "name">,
): Promise<PushDevice | null> {
  // A subscription belongs to the browser, and a token to the app on its phone: signing in as
  // someone else there moves it over, whatever room there is: it must not go on
  // receiving what is the other member's.
  const done = await env.DB.prepare(
    `INSERT INTO push_devices (id, user_id, endpoint, p256dh, auth, time_zone, name, created_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
     WHERE (SELECT COUNT(*) FROM push_devices WHERE user_id = ?2) < ?9
        OR EXISTS (SELECT 1 FROM push_devices WHERE endpoint = ?3)
     ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh,
       auth = excluded.auth, time_zone = excluded.time_zone, name = excluded.name`,
  )
    .bind(
      newId(),
      userId,
      given.endpoint,
      given.p256dh,
      given.auth,
      given.time_zone,
      given.name,
      now(),
      PUSH_DEVICES_MAX,
    )
    .run();
  if (done.meta.changes !== 1) return null;
  const row = await env.DB.prepare("SELECT * FROM push_devices WHERE endpoint = ?")
    .bind(given.endpoint)
    .first<DeviceRow>();
  return device(row as DeviceRow);
}

push.delete("/devices/:id", async (c) => {
  const done = await c.env.DB.prepare("DELETE FROM push_devices WHERE id = ? AND user_id = ?")
    .bind(c.req.param("id"), c.var.userId)
    .run();
  if (done.meta.changes !== 1) return c.json({ error: "no such device" }, 404);
  return c.body(null, 204);
});

push.post("/devices/:id/test", async (c) => {
  const keys = await services(c.env);
  if (!keys.browsers && !keys.apps) return c.json({ error: NOT_SET_UP }, 503);
  const row = await c.env.DB.prepare("SELECT * FROM push_devices WHERE id = ? AND user_id = ?")
    .bind(c.req.param("id"), c.var.userId)
    .first<DeviceRow>();
  if (!row) return c.json({ error: "no such device" }, 404);
  if (!reachable(keys, row)) return c.json({ error: NOT_SET_UP }, 503);
  const notice: Notice = {
    title: "A test from the Library",
    body: "Pushes reach this device. The Bulletin's come at most once a day.",
    navigate: `${c.env.WEB_ORIGIN}/bulletin`,
  };
  const status = await deliver(c.env, row, { notice, forApp: notice }, keys, {
    record: false,
  }).catch(() => 0);
  return c.json({ delivered: status >= 200 && status < 300, status } satisfies PushTest);
});
