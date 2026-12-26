/**
 * Web Push from the Worker with Web Crypto (epic #131 part 6, decision 489): the payload
 * encryption of RFC 8291 (`aes128gcm`, RFC 8188) and the VAPID signature of RFC 8292. No
 * library: both are a few calls to `crypto.subtle`, which the `web-push` package cannot use.
 */

const encoder = new TextEncoder();

export function base64url(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function fromBase64url(text: string): Uint8Array<ArrayBuffer> {
  const plain = atob(text.replaceAll("-", "+").replaceAll("_", "/").replace(/\s+/g, ""));
  const bytes = new Uint8Array(plain.length);
  for (let i = 0; i < plain.length; i++) bytes[i] = plain.charCodeAt(i);
  return bytes;
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** A signed token of the kind both push services ask for (ES256). */
export async function signToken(
  key: CryptoKey,
  header: Record<string, unknown>,
  claims: Record<string, unknown>,
): Promise<string> {
  const part = (value: unknown) => base64url(encoder.encode(JSON.stringify(value)));
  const signed = `${part(header)}.${part(claims)}`;
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    encoder.encode(signed),
  );
  return `${signed}.${base64url(new Uint8Array(signature))}`;
}

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, bytes: number) {
  const key = await crypto.subtle.importKey("raw", ikm as BufferSource, "HKDF", false, [
    "deriveBits",
  ]);
  return new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: salt as BufferSource, info: info as BufferSource },
      key,
      bytes * 8,
    ),
  );
}

/** A P-256 key pair for ECDH, from its raw private scalar and uncompressed public point. */
export async function ecdhKeyPair(privateKey: Uint8Array, publicKey: Uint8Array) {
  const jwk = {
    kty: "EC",
    crv: "P-256",
    d: base64url(privateKey),
    x: base64url(publicKey.slice(1, 33)),
    y: base64url(publicKey.slice(33, 65)),
  };
  return {
    privateKey: await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "ECDH", namedCurve: "P-256" },
      false,
      ["deriveBits"],
    ),
    publicKey,
  };
}

export interface Subscription {
  endpoint: string;
  /** The browser's public key (`keys.p256dh`), base64url. */
  p256dh: string;
  /** The authentication secret (`keys.auth`), base64url. */
  auth: string;
}

/** The record size written in the header; one record holds any payload this app sends. */
const RECORD_SIZE = 4096;

/**
 * Encrypts a payload for one subscription (RFC 8291). `salt` and `sender` are for the RFC's
 * example only; otherwise both are new for every message.
 */
export async function encrypt(
  payload: Uint8Array,
  subscription: Pick<Subscription, "p256dh" | "auth">,
  fixed: { salt?: Uint8Array; sender?: { privateKey: CryptoKey; publicKey: Uint8Array } } = {},
): Promise<Uint8Array<ArrayBuffer>> {
  const receiverPublic = fromBase64url(subscription.p256dh);
  const authSecret = fromBase64url(subscription.auth);
  const salt = fixed.salt ?? crypto.getRandomValues(new Uint8Array(16));
  let sender = fixed.sender;
  if (!sender) {
    const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
      "deriveBits",
    ])) as CryptoKeyPair;
    sender = {
      privateKey: pair.privateKey,
      publicKey: new Uint8Array(
        (await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer,
      ),
    };
  }
  const receiverKey = await crypto.subtle.importKey(
    "raw",
    receiverPublic,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const shared = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: receiverKey } as unknown as Parameters<SubtleCrypto["deriveBits"]>[0],
      sender.privateKey,
      256,
    ),
  );
  const keyInfo = concat(encoder.encode("WebPush: info\0"), receiverPublic, sender.publicKey);
  const ikm = await hkdf(authSecret, shared, keyInfo, 32);
  const cek = await hkdf(salt, ikm, encoder.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, encoder.encode("Content-Encoding: nonce\0"), 12);
  const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  // One record, the last: the payload and the delimiter 0x02.
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce },
      aes,
      concat(payload, new Uint8Array([2])),
    ),
  );
  const header = new Uint8Array(21);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header[20] = sender.publicKey.length;
  return concat(header, sender.publicKey, sealed);
}

/** The VAPID key: a P-256 key pair kept as the private key's JWK (the secret `VAPID_KEY`). */
export interface VapidKey {
  privateKey: CryptoKey;
  /** The uncompressed public point, base64url: the browser's `applicationServerKey`. */
  publicKey: string;
}

export async function vapidKey(jwkText: string): Promise<VapidKey> {
  const jwk = JSON.parse(jwkText) as JsonWebKey;
  if (!jwk.x || !jwk.y || !jwk.d) throw new Error("VAPID_KEY is not a P-256 private key JWK");
  const privateKey = await crypto.subtle.importKey(
    "jwk",
    { kty: "EC", crv: "P-256", d: jwk.d, x: jwk.x, y: jwk.y },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const publicKey = base64url(
    concat(new Uint8Array([4]), fromBase64url(jwk.x), fromBase64url(jwk.y)),
  );
  return { privateKey, publicKey };
}

/** A new VAPID key as the JWK text kept in the secret (used by the deploy's provisioning). */
export async function newVapidKey(): Promise<string> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
  return JSON.stringify({ kty: jwk.kty, crv: jwk.crv, d: jwk.d, x: jwk.x, y: jwk.y });
}

/** The `Authorization` header of RFC 8292 for one push service, good for 12 hours. */
export async function vapidAuthorization(
  key: VapidKey,
  endpoint: string,
  contact: string,
  at = Date.now(),
): Promise<string> {
  const token = await signToken(
    key.privateKey,
    { typ: "JWT", alg: "ES256" },
    {
      aud: new URL(endpoint).origin,
      exp: Math.floor(at / 1000) + 12 * 3600,
      sub: contact,
    },
  );
  return `vapid t=${token}, k=${key.publicKey}`;
}

/**
 * What a notification says, in the Declarative Web Push form (WebKit): Safari shows it with no
 * code running, and the app's service worker shows the same elsewhere.
 */
export interface Notice {
  title: string;
  body: string;
  /** Where a click opens. */
  navigate: string;
  /** The app icon's badge. */
  badge?: number;
}

export function declarative(notice: Notice) {
  return {
    web_push: 8030,
    notification: {
      title: notice.title,
      body: notice.body,
      navigate: notice.navigate,
      lang: "en",
      ...(notice.badge !== undefined ? { app_badge: String(notice.badge) } : {}),
    },
  };
}

export const PUSH_TIMEOUT_MS = 10_000;

/** Sends one push; the push service's status (201 sent, 404 or 410 gone). */
export async function sendPush(
  subscription: Subscription,
  notice: Notice,
  key: VapidKey,
  contact: string,
  fetchImpl: (request: Request) => Promise<Response> = (request) => fetch(request),
): Promise<number> {
  const body = await encrypt(encoder.encode(JSON.stringify(declarative(notice))), subscription);
  const response = await fetchImpl(
    new Request(subscription.endpoint, {
      method: "POST",
      headers: {
        Authorization: await vapidAuthorization(key, subscription.endpoint, contact),
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: String(24 * 3600),
        Urgency: "normal",
      },
      body,
      // A stalled push service must not hold the cron step or "Send a test".
      signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
    }),
  );
  return response.status;
}
