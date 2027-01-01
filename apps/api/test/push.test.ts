import { env } from "cloudflare:test";
import {
  isAppDevice,
  PUSH_DEVICES_MAX,
  PushDevice,
  PushDeviceList,
  PushKey,
  PushTest,
} from "@library/schema";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { appleKey, appleToken } from "../src/apple-push";
import {
  cardTitle,
  memberPush,
  PUSH_EVERY_MS,
  quiet,
  sendDuePushes,
  usePushService,
} from "../src/push";
import { memberEnv } from "../src/store/remote";
import {
  base64url,
  ecdhKeyPair,
  encrypt,
  fromBase64url,
  newVapidKey,
  vapidAuthorization,
  vapidKey,
} from "../src/web-push";
import { call, createUser, testEnv } from "./helpers";
import { moveToStore } from "./store-copy";

// RFC 8291, section 5 and appendix A.
const RFC = {
  plaintext: "When I grow up, I want to be a watermelon",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  receiverPrivate: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
  receiverPublic:
    "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  senderPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  senderPublic:
    "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  body:
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml" +
    "mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT" +
    "pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};

/** Decrypts a push as the browser would, with the RFC's receiver key. */
async function decrypt(body: Uint8Array): Promise<unknown> {
  const salt = body.slice(0, 16);
  const idLength = body[20] as number;
  const senderPublic = body.slice(21, 21 + idLength);
  const sealed = body.slice(21 + idLength);
  const receiver = await ecdhKeyPair(
    fromBase64url(RFC.receiverPrivate),
    fromBase64url(RFC.receiverPublic),
  );
  const senderKey = await crypto.subtle.importKey(
    "raw",
    senderPublic,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const shared = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: senderKey } as SubtleCryptoDeriveKeyAlgorithm,
      receiver.privateKey,
      256,
    ),
  );
  const hkdf = async (s: Uint8Array, ikm: Uint8Array, info: Uint8Array, n: number) =>
    new Uint8Array(
      await crypto.subtle.deriveBits(
        { name: "HKDF", hash: "SHA-256", salt: s, info },
        await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]),
        n * 8,
      ),
    );
  const text = new TextEncoder();
  const keyInfo = new Uint8Array([
    ...text.encode("WebPush: info\0"),
    ...fromBase64url(RFC.receiverPublic),
    ...senderPublic,
  ]);
  const ikm = await hkdf(fromBase64url(RFC.auth), shared, keyInfo, 32);
  const cek = await hkdf(salt, ikm, text.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, text.encode("Content-Encoding: nonce\0"), 12);
  const plain = new Uint8Array(
    await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: nonce },
      await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]),
      sealed,
    ),
  );
  expect(plain[plain.length - 1]).toBe(2);
  return JSON.parse(new TextDecoder().decode(plain.slice(0, -1)));
}

describe("Web Push encryption and VAPID (RFC 8291, RFC 8292)", () => {
  it("encrypts the RFC's example to the RFC's message", async () => {
    const sender = await ecdhKeyPair(
      fromBase64url(RFC.senderPrivate),
      fromBase64url(RFC.senderPublic),
    );
    const body = await encrypt(
      new TextEncoder().encode(RFC.plaintext),
      { p256dh: RFC.receiverPublic, auth: RFC.auth },
      { salt: fromBase64url(RFC.salt), sender },
    );
    expect(base64url(body)).toBe(RFC.body);
  });

  it("signs a VAPID token for the push service's origin that its key verifies", async () => {
    const key = await vapidKey(await newVapidKey());
    const header = await vapidAuthorization(
      key,
      "https://push.example.net/push/abc",
      "https://library.example",
      Date.UTC(2026, 11, 11),
    );
    const match = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header);
    expect(match).not.toBeNull();
    const [, head, claims, signature, k] = match as unknown as string[];
    expect(k).toBe(key.publicKey);
    expect(JSON.parse(new TextDecoder().decode(fromBase64url(claims as string)))).toEqual({
      aud: "https://push.example.net",
      exp: Date.UTC(2026, 11, 11) / 1000 + 12 * 3600,
      sub: "https://library.example",
    });
    const verifier = await crypto.subtle.importKey(
      "raw",
      fromBase64url(k as string),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    expect(
      await crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        verifier,
        fromBase64url(signature as string),
        new TextEncoder().encode(`${head}.${claims}`),
      ),
    ).toBe(true);
  });
});

/** Apple's service: what an app was sent, with its headers, and what it answers. */
const toApps: { endpoint: string; headers: Headers; payload: unknown }[] = [];
let appleAnswer = () => new Response(null, { status: 200 });
async function apple(request: Request) {
  toApps.push({ endpoint: request.url, headers: request.headers, payload: await request.json() });
  return appleAnswer();
}

/** The stand-in push service: what it was sent, and what it answers. */
const delivered: { endpoint: string; payload: unknown }[] = [];
let answer = 201;

let pushEnv: Env;
beforeAll(async () => {
  pushEnv = { ...testEnv, VAPID_KEY: await newVapidKey() };
  usePushService(async (request) => {
    if (isAppDevice(request.url)) return apple(request);
    const payload = await decrypt(new Uint8Array(await request.arrayBuffer()));
    expect(request.headers.get("Content-Encoding")).toBe("aes128gcm");
    expect(request.headers.get("Authorization")).toMatch(/^vapid t=/);
    delivered.push({ endpoint: request.url, payload });
    return new Response(null, { status: answer });
  });
});
afterEach(() => {
  delivered.length = 0;
  toApps.length = 0;
  appleAnswer = () => new Response(null, { status: 200 });
  answer = 201;
});

async function member(options: { push?: boolean; timeZone?: string } = {}) {
  const user = await createUser();
  await env.DB.prepare(
    "INSERT INTO memberships (user_id, settings, notes, created_at, updated_at) VALUES (?, ?, '', ?, ?)",
  )
    .bind(user.id, JSON.stringify({ pushNotifications: options.push ?? true }), 1, 1)
    .run();
  const added = await call(
    "/push/devices",
    {
      method: "POST",
      cookie: user.cookie,
      body: JSON.stringify({
        endpoint: `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`,
        keys: { p256dh: RFC.receiverPublic, auth: RFC.auth },
        timeZone: options.timeZone ?? "UTC",
        name: "Chrome on Mac",
      }),
    },
    pushEnv,
  );
  expect(added.status).toBe(201);
  return { ...user, device: PushDevice.parse(await added.json()) };
}

async function card(userId: string, body: string, at: number) {
  await env.DB.prepare(
    "INSERT INTO cards (id, user_id, kind, body, fades_at, created_at, updated_at) VALUES (?, ?, 'insight', ?, ?, ?, ?)",
  )
    .bind(crypto.randomUUID(), userId, body, at + 7 * 86_400_000, at, at)
    .run();
}

const mine = (endpoint: string) => delivered.filter((d) => d.endpoint === endpoint);
// Noon UTC: awake in UTC.
const NOON = Date.UTC(2026, 11, 11, 12);

describe("push devices", () => {
  it("gives the key, stores, lists, tests and removes a device", async () => {
    const plain = await createUser();
    expect(PushKey.parse(await (await call("/push/key", { cookie: plain.cookie })).json())).toEqual(
      {
        publicKey: null,
        apps: false,
      },
    );
    const { cookie, device } = await member();
    const key = PushKey.parse(await (await call("/push/key", { cookie }, pushEnv)).json());
    expect(key.publicKey).toMatch(/^B[A-Za-z0-9_-]{86}$/);
    const list = PushDeviceList.parse(await (await call("/push/devices", { cookie })).json());
    expect(list.devices.map((d) => d.name)).toEqual(["Chrome on Mac"]);

    const test = await call(`/push/devices/${device.id}/test`, { method: "POST", cookie }, pushEnv);
    expect(PushTest.parse(await test.json())).toEqual({ delivered: true, status: 201 });
    // A test is not a Bulletin push: the device is not "last notified".
    const tested = PushDeviceList.parse(await (await call("/push/devices", { cookie })).json());
    expect(tested.devices[0]?.lastPushAt).toBeNull();
    expect(mine(device.endpoint)[0]?.payload).toMatchObject({
      web_push: 8030,
      notification: { title: "A test from the Library", navigate: `${env.WEB_ORIGIN}/bulletin` },
    });

    expect((await call(`/push/devices/${device.id}`, { method: "DELETE", cookie })).status).toBe(
      204,
    );
    const after = PushDeviceList.parse(await (await call("/push/devices", { cookie })).json());
    expect(after.devices).toEqual([]);
  });

  it("keeps twenty devices for an account, and a device it has is still brought up to date (#807)", async () => {
    const { id, cookie } = await createUser();
    const add = (who: string, endpoint: string, name = "A browser") =>
      call("/push/devices", {
        method: "POST",
        cookie: who,
        body: JSON.stringify({
          endpoint: `https://fcm.googleapis.com/fcm/send/${endpoint}`,
          keys: { p256dh: "cDI1Ng", auth: "YXV0aA" },
          timeZone: "UTC",
          name,
        }),
      });
    for (let n = 0; n < PUSH_DEVICES_MAX; n++)
      expect((await add(cookie, `${id}-${n}`)).status).toBe(201);
    const full = await add(cookie, `${id}-more`);
    expect(full.status).toBe(409);
    expect(((await full.json()) as { error: string }).error).toContain("Remove one");
    const phone = await call("/push/apps", {
      method: "POST",
      cookie,
      body: JSON.stringify({
        token: "0a".repeat(32),
        service: "production",
        timeZone: "UTC",
        name: "iPhone",
      }),
    });
    expect(phone.status).toBe(409);
    const again = await add(cookie, `${id}-0`, "Renamed");
    expect(PushDevice.parse(await again.json()).name).toBe("Renamed");
    // A browser somebody else signed in to leaves them, full or not.
    const other = await createUser();
    expect((await add(other.cookie, `${id}-theirs`)).status).toBe(201);
    expect((await add(cookie, `${id}-theirs`)).status).toBe(201);
    const left = PushDeviceList.parse(
      await (await call("/push/devices", { cookie: other.cookie })).json(),
    );
    expect(left.devices).toEqual([]);
  });
});

describe("the push step", () => {
  it("titles a push with the card's first line, without Markdown's marks", () => {
    expect(cardTitle("## Three of your saves disagree about **backpressure**")).toBe(
      "Three of your saves disagree about backpressure",
    );
    expect(cardTitle("> Your note on `my_file_name.md` in [the post](https://x.test)")).toBe(
      "Your note on my_file_name.md in the post",
    );
    expect(cardTitle("\nWhy A > B, _mostly_ and *often*")).toBe("Why A > B, mostly and often");
  });

  it("sends nothing to a paused member, and the card's push once the account is resumed", async () => {
    const { id, device } = await member();
    await card(id, "A card that waits", NOON - 3600_000);
    await env.DB.prepare("UPDATE users SET paused_at = ?, paused_by = 'admin' WHERE id = ?")
      .bind(NOON - 60_000, id)
      .run();
    await sendDuePushes(pushEnv, NOON);
    expect(mine(device.endpoint)).toEqual([]);
    await env.DB.prepare("UPDATE users SET paused_at = NULL, paused_by = NULL WHERE id = ?")
      .bind(id)
      .run();
    await sendDuePushes(pushEnv, NOON);
    expect(mine(device.endpoint)).toHaveLength(1);
  });

  it("tells a member whose library is in a store from the store, once, and not from the step", async () => {
    const { id, device } = await member();
    await card(id, "A card in a library that moved", NOON - 3600_000);
    await moveToStore(id);
    // The step of the shared schedule leaves the account to its store.
    await sendDuePushes(pushEnv, NOON);
    expect(mine(device.endpoint)).toEqual([]);
    // The store reads the card and the member's wish from its library, the device from the register.
    const own = await memberEnv(pushEnv, id);
    expect(await memberPush(own, id, NOON)).toBeNull();
    expect(mine(device.endpoint)).toHaveLength(1);
    expect(await memberPush(own, id, NOON + 60_000)).toBeNull();
    expect(mine(device.endpoint)).toHaveLength(1);
    // A newer card the same day waits for the day to be over, and the store is told when that is.
    await own.DB.prepare(
      "INSERT INTO cards (id, user_id, kind, body, fades_at, created_at, updated_at) VALUES (?, ?, 'insight', 'A newer card', ?, ?, ?)",
    )
      .bind(crypto.randomUUID(), id, NOON + 8 * 86_400_000, NOON + 3600_000, NOON + 3600_000)
      .run();
    expect(await memberPush(own, id, NOON + 2 * 3600_000)).toBe(NOON + PUSH_EVERY_MS);
    expect(mine(device.endpoint)).toHaveLength(1);
    expect(await memberPush(own, id, NOON + PUSH_EVERY_MS)).toBeNull();
    expect(mine(device.endpoint)).toHaveLength(2);
    // While every device is asleep the store waits for the hour the first of them wakes.
    await own.DB.prepare(
      "INSERT INTO cards (id, user_id, kind, body, fades_at, created_at, updated_at) VALUES (?, ?, 'insight', 'A card at night', ?, ?, ?)",
    )
      .bind(
        crypto.randomUUID(),
        id,
        NOON + 9 * 86_400_000,
        NOON + 2 * PUSH_EVERY_MS,
        NOON + 2 * PUSH_EVERY_MS,
      )
      .run();
    const night = NOON + 2 * PUSH_EVERY_MS + 12 * 3600_000;
    const morning = (await memberPush(own, id, night + 20 * 60_000)) as number;
    expect(mine(device.endpoint)).toHaveLength(2);
    expect(morning).toBeGreaterThan(night + 3600_000);
    expect(morning % 3600_000).toBe(0);
    expect(quiet("UTC", morning - 1)).toBe(true);
    expect(quiet("UTC", morning)).toBe(false);
    // And then it is told.
    expect(await memberPush(own, id, morning)).toBeNull();
    expect(mine(device.endpoint)).toHaveLength(3);
    // With a new card and no device to reach, it looks again a day later: one may be added by then.
    await own.DB.prepare(
      "INSERT INTO cards (id, user_id, kind, body, fades_at, created_at, updated_at) VALUES (?, ?, 'insight', 'A card for no device', ?, ?, ?)",
    )
      .bind(crypto.randomUUID(), id, morning + 9 * 86_400_000, morning + 1, morning + 1)
      .run();
    await env.DB.prepare("DELETE FROM push_devices WHERE user_id = ?").bind(id).run();
    const later = morning + 2 * PUSH_EVERY_MS;
    expect(await memberPush(own, id, later)).toBe(later + PUSH_EVERY_MS);
  });

  it("sends one push a day for a newer card, with the newest card and how many more", async () => {
    const { id, device } = await member();
    await card(id, "## Three of your saves disagree about **backpressure**", NOON - 3600_000);
    await card(id, "An older card", NOON - 7200_000);
    await sendDuePushes(pushEnv, NOON);
    expect(mine(device.endpoint).map((d) => d.payload)).toEqual([
      {
        web_push: 8030,
        notification: {
          title: "Three of your saves disagree about backpressure",
          body: "and 1 more card on the Bulletin",
          navigate: `${env.WEB_ORIGIN}/bulletin`,
          lang: "en",
          app_badge: "2",
        },
      },
    ]);

    // Run again, and again after a new card the same day: nothing more.
    await sendDuePushes(pushEnv, NOON + 60_000);
    await card(id, "A new card", NOON + 3600_000);
    await sendDuePushes(pushEnv, NOON + 2 * 3600_000);
    expect(mine(device.endpoint)).toHaveLength(1);

    // A day later, the new card is pushed.
    await sendDuePushes(pushEnv, NOON + PUSH_EVERY_MS + 3600_000);
    expect(mine(device.endpoint)).toHaveLength(2);
    // And with no newer card, nothing.
    await sendDuePushes(pushEnv, NOON + 3 * PUSH_EVERY_MS);
    expect(mine(device.endpoint)).toHaveLength(2);
  });

  it("is safe to run twice at once", async () => {
    const { id, device } = await member();
    await card(id, "Once only", NOON - 60_000);
    await Promise.all([sendDuePushes(pushEnv, NOON), sendDuePushes(pushEnv, NOON)]);
    expect(mine(device.endpoint)).toHaveLength(1);
  });

  it("sends nothing with the setting off, or in the device's quiet hours", async () => {
    const off = await member({ push: false });
    await card(off.id, "Not wanted", NOON - 60_000);
    // 23:00 in Tokyo at 14:00 UTC.
    const night = await member({ timeZone: "Asia/Tokyo" });
    await card(night.id, "Too late", NOON - 60_000);
    const at = Date.UTC(2026, 11, 11, 14);
    expect(quiet("Asia/Tokyo", at)).toBe(true);
    await sendDuePushes(pushEnv, at);
    expect(mine(off.device.endpoint)).toEqual([]);
    expect(mine(night.device.endpoint)).toEqual([]);
    // Morning in Tokyo: it goes.
    await sendDuePushes(pushEnv, Date.UTC(2026, 11, 12, 0));
    expect(mine(night.device.endpoint)).toHaveLength(1);
  });

  it("removes a device the push service answers 410 for", async () => {
    const { id, cookie, device } = await member();
    await card(id, "Gone", NOON - 60_000);
    answer = 410;
    expect(await sendDuePushes(pushEnv, NOON)).toMatchObject({ gone: 1 });
    const list = PushDeviceList.parse(await (await call("/push/devices", { cookie })).json());
    expect(list.devices.find((d) => d.id === device.id)).toBeUndefined();
  });

  it("tries again on the next run when no device took the push", async () => {
    const { id, device } = await member();
    await card(id, "Try again", NOON - 60_000);
    answer = 500;
    expect(await sendDuePushes(pushEnv, NOON)).toEqual({ sent: 0, gone: 0 });
    answer = 201;
    expect(await sendDuePushes(pushEnv, NOON + 15 * 60_000)).toEqual({ sent: 1, gone: 0 });
    expect(mine(device.endpoint)).toHaveLength(2);
    // Taken now: nothing more today.
    await sendDuePushes(pushEnv, NOON + 30 * 60_000);
    expect(mine(device.endpoint)).toHaveLength(2);
  });

  it("refuses an endpoint that is not a browser's push service", async () => {
    const { cookie } = await createUser();
    for (const endpoint of [
      "https://example.com/push/abc",
      "https://fcm.googleapis.com.example.com/x",
      "https://fcm.googleapis.com:8443/x",
      "https://api.push.apple.com/3/device/00fc13ad",
      "http://fcm.googleapis.com/x",
    ]) {
      const response = await call(
        "/push/devices",
        {
          method: "POST",
          cookie,
          body: JSON.stringify({
            endpoint,
            keys: { p256dh: RFC.receiverPublic, auth: RFC.auth },
            timeZone: "UTC",
            name: "Chrome on Mac",
          }),
        },
        pushEnv,
      );
      expect(response.status, endpoint).toBe(400);
    }
  });

  it("treats a VAPID_KEY it cannot read as no key", async () => {
    const { id, cookie, device } = await member();
    await card(id, "Bad key", NOON - 60_000);
    const broken = { ...testEnv, VAPID_KEY: '{"kty":"EC"}' };
    expect(await sendDuePushes(broken, NOON)).toEqual({ sent: 0, gone: 0 });
    const response = await call("/push/key", { cookie }, broken);
    expect(PushKey.parse(await response.json())).toEqual({ publicKey: null, apps: false });
    expect(mine(device.endpoint)).toEqual([]);
  });

  it("sends nothing where no VAPID key is set", async () => {
    const { id, device } = await member();
    await card(id, "No key", NOON - 60_000);
    expect(await sendDuePushes(testEnv, NOON)).toEqual({ sent: 0, gone: 0 });
    expect(mine(device.endpoint)).toEqual([]);
  });
});

describe("pushes to the iPhone app", () => {
  let appEnv: Env;
  let publicKey: CryptoKey;
  beforeAll(async () => {
    const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    publicKey = pair.publicKey;
    const der = (await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer;
    const text = btoa(String.fromCharCode(...new Uint8Array(der)));
    appEnv = {
      ...pushEnv,
      APPLE_APP: "app.inkandwit.test" as Env["APPLE_APP"],
      APPLE_PUSH_KEY: `-----BEGIN PRIVATE KEY-----\n${text.replace(/.{64}/g, "$&\n")}\n-----END PRIVATE KEY-----\n`,
      APPLE_PUSH_KEY_ID: "ABC123DEFG",
      APPLE_TEAM_ID: "DEF123GHIJ",
    };
  });

  const token = () => crypto.randomUUID().replaceAll("-", "").repeat(2);
  const register = (cookie: string, body: unknown) =>
    call("/push/apps", { method: "POST", cookie, body: JSON.stringify(body) }, appEnv);

  /** A member with the setting on and the app on a phone. */
  async function withApp(service = "production") {
    const user = await member();
    const mineToo = token();
    const added = await register(user.cookie, {
      token: mineToo.toUpperCase(),
      service,
      timeZone: "UTC",
      name: "The app on iPhone",
    });
    expect(added.status).toBe(201);
    return { ...user, token: mineToo, app: PushDevice.parse(await added.json()) };
  }
  const sentTo = (endpoint: string) => toApps.filter((push) => push.endpoint === endpoint);

  it("says whether it is set up, and only when the key is whole", async () => {
    const { cookie } = await createUser();
    const apps = async (env: Env) =>
      PushKey.parse(await (await call("/push/key", { cookie }, env)).json()).apps;
    expect(await apps(appEnv)).toBe(true);
    expect(await apps({ ...appEnv, APPLE_TEAM_ID: "" })).toBe(false);
    expect(await apps({ ...appEnv, APPLE_PUSH_KEY: "no key" })).toBe(false);
  });

  it("signs with the team's key, and gives one time to every token of a half hour", async () => {
    const key = await appleKey(
      // As a secret pasted into one line holds it.
      (appEnv.APPLE_PUSH_KEY as string).replaceAll("\n", "\\n"),
      "ABC123DEFG",
      "DEF123GHIJ",
    );
    const at = Date.UTC(2026, 11, 11, 12, 29);
    const [head, claims, signature] = (await appleToken(key, at)).split(".") as string[];
    const read = (part?: string) =>
      JSON.parse(new TextDecoder().decode(fromBase64url(part as string)));
    expect(read(head)).toEqual({ alg: "ES256", kid: "ABC123DEFG" });
    expect(read(claims)).toEqual({ iss: "DEF123GHIJ", iat: Date.UTC(2026, 11, 11, 12) / 1000 });
    expect(
      await crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        publicKey,
        fromBase64url(signature as string),
        new TextEncoder().encode(`${head}.${claims}`),
      ),
    ).toBe(true);
  });

  it("goes to Apple's service with the number of new cards and none of their words", async () => {
    const { id, device, app, token } = await withApp();
    expect(app.endpoint).toBe(`https://api.push.apple.com/3/device/${token}`);
    await card(id, "A thought about **backpressure**", NOON - 3600_000);
    await card(id, "Another", NOON - 7200_000);
    await sendDuePushes(appEnv, NOON);
    // The browser and the app are both told, in the day's one push.
    expect(mine(device.endpoint)).toHaveLength(1);
    const [push] = sentTo(app.endpoint);
    expect(push?.payload).toEqual({
      aps: {
        alert: {
          title: "The Librarian has something for you",
          body: "2 new cards on the Bulletin",
        },
        "thread-id": "bulletin",
        badge: 2,
      },
      open: "/bulletin",
    });
    expect(push?.headers.get("Authorization")).toMatch(/^bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    expect(push?.headers.get("apns-topic")).toBe("app.inkandwit.test");
    expect(push?.headers.get("apns-push-type")).toBe("alert");
    await sendDuePushes(appEnv, NOON + 3600_000);
    expect(sentTo(app.endpoint)).toHaveLength(1);
  });

  it("goes to the service of the app it is, and a test tells that it arrives", async () => {
    const { cookie, app } = await withApp("sandbox");
    expect(app.endpoint).toMatch(/^https:\/\/api\.sandbox\.push\.apple\.com\/3\/device\//);
    const path = `/push/devices/${app.id}/test`;
    const test = await call(path, { method: "POST", cookie }, appEnv);
    expect(PushTest.parse(await test.json())).toEqual({ delivered: true, status: 200 });
    // Without Apple's key the browsers keep theirs, and the app is told that it has none.
    expect((await call(path, { method: "POST", cookie }, pushEnv)).status).toBe(503);
  });

  it("sends the browser's push where Apple's key is not set", async () => {
    const { id, device, app } = await withApp();
    await card(id, "For the browser", NOON - 60_000);
    expect(await sendDuePushes(pushEnv, NOON)).toMatchObject({ sent: 1 });
    expect(mine(device.endpoint)).toHaveLength(1);
    expect(sentTo(app.endpoint)).toEqual([]);
  });

  it.each([
    ["deleted from the phone", () => Response.json({ reason: "Unregistered" }, { status: 410 }), 0],
    [
      "a token of Apple's other service",
      () => Response.json({ reason: "BadDeviceToken" }, { status: 400 }),
      1,
    ],
    [
      "refused for a reason of ours",
      () => Response.json({ reason: "DeviceTokenNotForTopic" }, { status: 400 }),
      1,
    ],
  ])("forgets an app only when it is gone: %s", async (_, answers, left) => {
    const { id, cookie, app } = await withApp();
    await card(id, "Gone", NOON - 60_000);
    appleAnswer = answers;
    await sendDuePushes(appEnv, NOON);
    const list = PushDeviceList.parse(await (await call("/push/devices", { cookie })).json());
    expect(list.devices.filter((d) => d.id === app.id)).toHaveLength(left);
  });

  it("logs why Apple refused a push, in Apple's word and without the token", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { cookie, app } = await withApp();
      const path = `/push/devices/${app.id}/test`;
      for (const reason of ["InvalidProviderToken", `no word: ${app.endpoint}`]) {
        appleAnswer = () => Response.json({ reason }, { status: 403 });
        await call(path, { method: "POST", cookie }, appEnv);
      }
      expect(warn.mock.calls).toEqual([
        ["Apple refused a push: 403 InvalidProviderToken"],
        ["Apple refused a push: 403 no reason"],
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  it("moves a phone to who signs in on it, and takes only what is a token", async () => {
    const first = await withApp();
    const second = await createUser();
    const body = { token: first.token, service: "production", timeZone: "UTC", name: "iPhone" };
    expect((await register(second.cookie, body)).status).toBe(201);
    const list = PushDeviceList.parse(
      await (await call("/push/devices", { cookie: first.cookie })).json(),
    );
    expect(list.devices.map((d) => d.id)).toEqual([first.device.id]);
    for (const token of ["../../x", "00", `${first.token}?a=b`]) {
      expect((await register(second.cookie, { ...body, token })).status, token).toBe(400);
    }
  });
});
