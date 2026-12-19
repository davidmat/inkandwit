/**
 * Google as it is asked who somebody is (milestone 19, criterion 9; decision 816): OpenID
 * Connect's authorization code flow, as Google's own page describes it
 * (https://developers.google.com/identity/openid-connect/openid-connect), with PKCE, a state and
 * a nonce. This file knows Google, and whether signing in with it is on here; it knows nothing
 * of accounts, which is `google-sign-in.ts`.
 *
 * Only `openid` and `email` are asked for. Who the person is to this app is Google's `sub`, "unique
 * among all Google Accounts and never reused"; the address is kept as a label and matched on
 * nowhere. The ID token comes straight from Google's token endpoint, over TLS and against the
 * client secret, which Google says is proof enough; its signature, issuer, audience, expiry and
 * nonce are checked all the same.
 */
import { base64url, fromBase64url, now } from "./util";

const DISCOVERY = "https://accounts.google.com/.well-known/openid-configuration";
const ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
/** How long this Worker instance keeps Google's addresses and keys before asking again. */
const KEPT_MS = 3600_000;
/** A key id that is not known is looked for at Google again, this often at most. */
const KEYS_AGAIN_MS = 60_000;

type Network = (input: string, init?: RequestInit) => Promise<Response>;
const internet: Network = (input, init) => fetch(input, init);
let network = internet;
/** Tests answer Google with a stand-in. Also forgets what was kept from the Google before it. */
export function useGoogle(stand: Network | null) {
  network = stand ?? internet;
  endpoints = null;
  keys = null;
}

/** Something Google said, or failed to say. Its words go to the log and never to a member. */
export class GoogleError extends Error {}

/** The client's id and secret, or null where they are not set: then there is no Google here. */
export function googleClient(
  env: Pick<Env, "GOOGLE_CLIENT_ID" | "GOOGLE_CLIENT_SECRET">,
): { id: string; secret: string } | null {
  const id = env.GOOGLE_CLIENT_ID?.trim();
  const secret = env.GOOGLE_CLIENT_SECRET?.trim();
  return id && secret ? { id, secret } : null;
}

/** The row of `portal_settings` that turns signing in with Google on. */
export const GOOGLE_SETTING = "google_sign_in";

/**
 * Whether members can sign in with Google here: "unset" while the Worker has no client, and
 * otherwise as the admin set it in the portal, which is off until it is turned on (decision 818).
 */
export async function googleSignIn(
  env: Pick<Env, "DB" | "GOOGLE_CLIENT_ID" | "GOOGLE_CLIENT_SECRET">,
): Promise<"on" | "off" | "unset"> {
  if (!googleClient(env)) return "unset";
  const row = await env.DB.prepare("SELECT value FROM portal_settings WHERE key = ?")
    .bind(GOOGLE_SETTING)
    .first<{ value: string }>();
  return row?.value === "1" ? "on" : "off";
}

interface Endpoints {
  authorization: string;
  token: string;
  keys: string;
}
let endpoints: { at: number; found: Endpoints } | null = null;

/** Only Google's own hosts are sent anything, whatever a discovery document says. */
function googles(address: unknown): string {
  const url = typeof address === "string" ? URL.parse(address) : null;
  const host = url?.hostname ?? "";
  if (
    url?.protocol !== "https:" ||
    !(host === "accounts.google.com" || host.endsWith(".googleapis.com"))
  )
    throw new GoogleError("the discovery document names an address that is not Google's");
  return url.href;
}

/** Google's addresses, from its discovery document, as Google asks. */
async function discover(): Promise<Endpoints> {
  const at = now();
  if (endpoints && at - endpoints.at < KEPT_MS) return endpoints.found;
  const answer = await network(DISCOVERY);
  if (!answer.ok) throw new GoogleError(`the discovery document answered ${answer.status}`);
  const document = (await answer.json()) as Record<string, unknown>;
  const found = {
    authorization: googles(document.authorization_endpoint),
    token: googles(document.token_endpoint),
    keys: googles(document.jwks_uri),
  };
  endpoints = { at, found };
  return found;
}

/** The S256 challenge of a PKCE verifier. */
export async function challengeOf(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

/** The address at Google the browser is sent to. The person chooses which account there. */
export async function authorizationUrl(
  clientId: string,
  redirectUri: string,
  flow: { state: string; nonce: string; verifier: string },
): Promise<string> {
  const url = new URL((await discover()).authorization);
  url.search = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    scope: "openid email",
    redirect_uri: redirectUri,
    state: flow.state,
    nonce: flow.nonce,
    code_challenge: await challengeOf(flow.verifier),
    code_challenge_method: "S256",
    prompt: "select_account",
  }).toString();
  return url.href;
}

interface Jwk {
  kid?: string;
  kty?: string;
  alg?: string;
  use?: string;
  n?: string;
  e?: string;
}
let keys: { at: number; byId: Map<string, Jwk> } | null = null;

async function signingKey(id: string): Promise<CryptoKey> {
  const at = now();
  const stale =
    !keys || at - keys.at > KEPT_MS || (!keys.byId.has(id) && at - keys.at > KEYS_AGAIN_MS);
  if (stale) {
    const answer = await network((await discover()).keys);
    if (!answer.ok) throw new GoogleError(`the keys answered ${answer.status}`);
    const set = (await answer.json()) as { keys?: Jwk[] };
    keys = {
      at,
      byId: new Map(
        (set.keys ?? []).filter((key) => key.kid && key.kty === "RSA").map((key) => [key.kid, key]),
      ) as Map<string, Jwk>,
    };
  }
  const jwk = keys?.byId.get(id);
  if (!jwk) throw new GoogleError("the ID token is signed with a key Google does not list");
  return crypto.subtle.importKey(
    "jwk",
    { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true } as JsonWebKey,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
}

const json = (part: string): Record<string, unknown> =>
  JSON.parse(new TextDecoder().decode(fromBase64url(part))) as Record<string, unknown>;

/** Who Google says came back: its id for the person, and the address it showed, if confirmed. */
export interface GooglePerson {
  subject: string;
  label: string | null;
}

/** Reads an ID token after checking its signature and that it was made for this round trip. */
export async function personOf(
  idToken: unknown,
  expected: { clientId: string; nonce: string },
  at = now(),
): Promise<GooglePerson> {
  const parts = typeof idToken === "string" ? idToken.split(".") : [];
  const [head, body, signature] = parts;
  if (parts.length !== 3 || !head || !body || !signature)
    throw new GoogleError("the answer holds no ID token");
  let header: Record<string, unknown>;
  let claims: Record<string, unknown>;
  try {
    header = json(head);
    claims = json(body);
  } catch {
    throw new GoogleError("the ID token cannot be read");
  }
  if (header.alg !== "RS256" || typeof header.kid !== "string")
    throw new GoogleError("the ID token is not signed as Google signs");
  const signed = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    await signingKey(header.kid),
    fromBase64url(signature),
    new TextEncoder().encode(`${head}.${body}`),
  );
  if (!signed) throw new GoogleError("the ID token's signature is not Google's");
  if (typeof claims.iss !== "string" || !ISSUERS.has(claims.iss))
    throw new GoogleError("the ID token is not from Google");
  if (claims.aud !== expected.clientId) throw new GoogleError("the ID token is for another app");
  if (typeof claims.exp !== "number" || claims.exp * 1000 <= at)
    throw new GoogleError("the ID token is too old");
  if (claims.nonce !== expected.nonce)
    throw new GoogleError("the ID token belongs to another round trip");
  const subject = claims.sub;
  if (typeof subject !== "string" || subject.length === 0 || subject.length > 255)
    throw new GoogleError("the ID token names nobody");
  const confirmed = claims.email_verified === true || claims.email_verified === "true";
  const email = claims.email;
  const label =
    confirmed && typeof email === "string" && email.length <= 254 ? email.toLowerCase() : null;
  return { subject, label };
}

/** Exchanges the code Google handed the browser for who it was, once. */
export async function redeem(
  client: { id: string; secret: string },
  redirectUri: string,
  code: string,
  flow: { nonce: string; verifier: string },
): Promise<GooglePerson> {
  const answer = await network((await discover()).token, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: client.id,
      client_secret: client.secret,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
      code_verifier: flow.verifier,
    }).toString(),
  });
  if (!answer.ok) {
    // Google's reason is a short word such as `invalid_grant`; nothing of the code is logged.
    const said = (await answer.json().catch(() => null)) as { error?: unknown } | null;
    throw new GoogleError(
      `the code was not taken: ${answer.status} ${typeof said?.error === "string" ? said.error.slice(0, 60) : ""}`,
    );
  }
  const tokens = (await answer.json().catch(() => null)) as { id_token?: unknown } | null;
  return personOf(tokens?.id_token, { clientId: client.id, nonce: flow.nonce });
}
