/**
 * A passkey in software, for the staging test account (decision 940, `docs/staging-testing.md`).
 * It answers the app's own registration and sign-in the way a browser and a platform
 * authenticator would (ES256, "none" attestation), and it can be written to a file and read back,
 * so one passkey made once signs in from any thread.
 *
 * Only WebCrypto: no Node module, so it is the same code under Node and in a browser.
 */

/** What is kept of the passkey: enough to sign in again, and nothing the server does not know. */
export type SavedPasskey = {
  /** The web app's origin: the passkey's relying party, so it works there and nowhere else. */
  web: string;
  /** The API's origin, where the sign-in is asked. */
  api: string;
  credentialId: string;
  /** The account's id as the server gave it at registration (base64url). */
  userHandle: string;
  privateKey: JsonWebKey;
  /** The account, once the API made it; a passkey kept before the answer has none yet. */
  account?: { id: string; name: string };
};

type Cbor = number | string | Uint8Array | Map<Cbor, Cbor> | { [key: string]: Cbor };

function head(major: number, value: number): number[] {
  if (value < 24) return [(major << 5) | value];
  if (value < 0x100) return [(major << 5) | 24, value];
  if (value < 0x10000) return [(major << 5) | 25, value >> 8, value & 0xff];
  return [
    (major << 5) | 26,
    (value >>> 24) & 0xff,
    (value >> 16) & 0xff,
    (value >> 8) & 0xff,
    value & 0xff,
  ];
}

/** The subset of CBOR an attestation object and a COSE key use. */
function cbor(value: Cbor): Uint8Array {
  const out: number[] = [];
  const write = (v: Cbor) => {
    if (typeof v === "number") out.push(...(v >= 0 ? head(0, v) : head(1, -1 - v)));
    else if (typeof v === "string") {
      const bytes = new TextEncoder().encode(v);
      out.push(...head(3, bytes.length), ...bytes);
    } else if (v instanceof Uint8Array) out.push(...head(2, v.length), ...v);
    else {
      const entries = v instanceof Map ? [...v.entries()] : Object.entries(v);
      out.push(...head(5, entries.length));
      for (const [key, val] of entries) {
        write(key);
        write(val);
      }
    }
  };
  write(value);
  return new Uint8Array(out);
}

export const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const fromB64url = (s: string) =>
  Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};
const sha256 = async (bytes: Uint8Array) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));

/** ECDSA signatures from WebCrypto are r||s; WebAuthn wants ASN.1 DER. */
function derSignature(raw: Uint8Array): Uint8Array {
  const integer = (bytes: Uint8Array) => {
    let i = 0;
    while (i < bytes.length - 1 && bytes[i] === 0) i++;
    let trimmed = bytes.slice(i);
    if ((trimmed[0] ?? 0) & 0x80) trimmed = concat(new Uint8Array([0]), trimmed);
    return concat(new Uint8Array([0x02, trimmed.length]), trimmed);
  };
  const body = concat(integer(raw.slice(0, 32)), integer(raw.slice(32)));
  return concat(new Uint8Array([0x30, body.length]), body);
}

// Flags: user present (0x01), user verified (0x04), attested credential data (0x40). The passkey
// checks who uses it, as a fingerprint would, so a session it starts counts as a recent check.
const SIGN_IN_FLAGS = 0x05;
const REGISTER_FLAGS = 0x45;

/**
 * The signature counter is always 0, as many platform passkeys send it: the server then checks no
 * order, so the saved passkey needs no state written back after each sign-in.
 */
async function authenticatorData(rpId: string, flags: number, attested = new Uint8Array()) {
  return concat(
    await sha256(new TextEncoder().encode(rpId)),
    new Uint8Array([flags]),
    new Uint8Array(4),
    attested,
  );
}

function clientData(type: string, challenge: string, origin: string) {
  return new TextEncoder().encode(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
}

/**
 * Answers `navigator.credentials.create()` for the options the API gave, and returns the response
 * to send with what is to be kept of the passkey once the account exists.
 */
export async function createPasskey(
  web: string,
  options: { challenge: string; user: { id: string } },
) {
  const keys = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const credentialId = crypto.getRandomValues(new Uint8Array(16));
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  const coseKey = cbor(
    new Map<Cbor, Cbor>([
      [1, 2], // kty: EC2
      [3, -7], // alg: ES256
      [-1, 1], // crv: P-256
      [-2, fromB64url(jwk.x ?? "")],
      [-3, fromB64url(jwk.y ?? "")],
    ]),
  );
  const attested = concat(
    new Uint8Array(16), // AAGUID
    new Uint8Array([0, credentialId.length]),
    credentialId,
    coseKey,
  );
  const authData = await authenticatorData(new URL(web).hostname, REGISTER_FLAGS, attested);
  const id = b64url(credentialId);
  return {
    response: {
      id,
      rawId: id,
      type: "public-key",
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64url(clientData("webauthn.create", options.challenge, web)),
        attestationObject: b64url(cbor({ fmt: "none", attStmt: {}, authData })),
        transports: ["internal"],
      },
    },
    credentialId: id,
    userHandle: options.user.id,
    privateKey: await crypto.subtle.exportKey("jwk", keys.privateKey),
  };
}

/** Answers `navigator.credentials.get()` with a saved passkey. */
export async function usePasskey(passkey: SavedPasskey, options: { challenge: string }) {
  const key = await crypto.subtle.importKey(
    "jwk",
    passkey.privateKey,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const authData = await authenticatorData(new URL(passkey.web).hostname, SIGN_IN_FLAGS);
  const data = clientData("webauthn.get", options.challenge, passkey.web);
  const raw = new Uint8Array(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      concat(authData, await sha256(data)),
    ),
  );
  return {
    id: passkey.credentialId,
    rawId: passkey.credentialId,
    type: "public-key",
    clientExtensionResults: {},
    response: {
      clientDataJSON: b64url(data),
      authenticatorData: b64url(authData),
      signature: b64url(derSignature(raw)),
      userHandle: passkey.userHandle,
    },
  };
}
