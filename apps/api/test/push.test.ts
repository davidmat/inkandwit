import { env } from "cloudflare:test";
import { PushDevice, PushDeviceList, PushKey, PushTest } from "@library/schema";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { cardTitle, PUSH_EVERY_MS, quiet, sendDuePushes, usePushService } from "../src/push";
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

/** The stand-in push service: what it was sent, and what it answers. */
const delivered: { endpoint: string; payload: unknown }[] = [];
let answer = 201;

let pushEnv: Env;
beforeAll(async () => {
  pushEnv = { ...testEnv, VAPID_KEY: await newVapidKey() };
  usePushService(async (request) => {
    const payload = await decrypt(new Uint8Array(await request.arrayBuffer()));
    expect(request.headers.get("Content-Encoding")).toBe("aes128gcm");
    expect(request.headers.get("Authorization")).toMatch(/^vapid t=/);
    delivered.push({ endpoint: request.url, payload });
    return new Response(null, { status: answer });
  });
});
afterEach(() => {
  delivered.length = 0;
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
    expect(PushKey.parse(await response.json())).toEqual({ publicKey: null });
    expect(mine(device.endpoint)).toEqual([]);
  });

  it("sends nothing where no VAPID key is set", async () => {
    const { id, device } = await member();
    await card(id, "No key", NOON - 60_000);
    expect(await sendDuePushes(testEnv, NOON)).toEqual({ sent: 0, gone: 0 });
    expect(mine(device.endpoint)).toEqual([]);
  });
});
