/**
 * Google's stand-in for the API tests: the discovery document, the keys and the token endpoint,
 * answered inside the test with ID tokens signed by a key made here. No test reaches Google.
 *
 * It is as strict as Google where that shows the app does its part: a code is exchanged once,
 * only with the client's secret, the redirect address the browser was sent with and the PKCE
 * verifier whose challenge that address carried.
 */
import { challengeOf, useGoogle } from "../src/google";
import { base64url, randomToken } from "../src/util";
import { call, testEnv } from "./helpers";

export const CLIENT = {
  id: "1234567890-standin.apps.googleusercontent.test",
  secret: "the-stand-ins-secret",
};

/** The Worker's bindings with a Google client, as the deploy gives production its own. */
export const googleEnv = (): Env => ({
  ...testEnv,
  GOOGLE_CLIENT_ID: CLIENT.id,
  GOOGLE_CLIENT_SECRET: CLIENT.secret,
});

/** A Google account, as its ID token describes it. */
export interface Person {
  sub: string;
  email?: string;
  email_verified?: boolean | string;
}

let made = 0;
/** A Google account nobody used before, with a confirmed address. */
export const person = (name = "member"): Required<Person> => {
  made += 1;
  const sub = `${Date.now()}${String(made).padStart(6, "0")}`;
  // The address tells nothing of the id, as at Google.
  const email = `${name}.${randomToken().slice(0, 10).toLowerCase()}@gmail.test`;
  return { sub, email, email_verified: true };
};

const encode = (value: unknown) => base64url(new TextEncoder().encode(JSON.stringify(value)));
const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

interface Approved {
  person: Person;
  clientId: string;
  redirectUri: string;
  challenge: string;
  nonce: string;
}

export class StandInGoogle {
  /** Every address the app asked, oldest first. */
  asked: string[] = [];
  /** What the discovery document says; a test may change it. */
  discovery: Record<string, unknown> = {
    issuer: "https://accounts.google.com",
    authorization_endpoint: "https://accounts.google.com/o/oauth2/v2/auth",
    token_endpoint: "https://oauth2.googleapis.com/token",
    jwks_uri: "https://www.googleapis.com/oauth2/v3/certs",
    code_challenge_methods_supported: ["plain", "S256"],
  };
  /** Changes the claims of the next ID tokens; null leaves them as Google makes them. */
  alter: ((claims: Record<string, unknown>) => Record<string, unknown>) | null = null;
  /** The last body the token endpoint was sent. */
  lastExchange: URLSearchParams | null = null;
  readonly kid = "stand-in-key-1";
  #keys: CryptoKeyPair;
  #codes = new Map<string, Approved>();

  private constructor(keys: CryptoKeyPair) {
    this.#keys = keys;
  }

  static keys = () =>
    crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    ) as Promise<CryptoKeyPair>;

  /** Makes the stand-in and puts it where the app looks for Google. */
  static async open(): Promise<StandInGoogle> {
    const google = new StandInGoogle(await StandInGoogle.keys());
    useGoogle(google.network);
    return google;
  }

  /** Puts the real Google back, which no test asks. */
  close() {
    useGoogle(null);
  }

  /** An ID token with these claims, signed as Google signs unless a test says otherwise. */
  async sign(
    claims: Record<string, unknown>,
    how: { key?: CryptoKey; kid?: string; alg?: string } = {},
  ): Promise<string> {
    const head = encode({ alg: how.alg ?? "RS256", kid: how.kid ?? this.kid, typ: "JWT" });
    const body = encode(claims);
    const signature = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      how.key ?? this.#keys.privateKey,
      new TextEncoder().encode(`${head}.${body}`),
    );
    return `${head}.${body}.${base64url(new Uint8Array(signature))}`;
  }

  /** The claims Google puts in an ID token for this person and this round trip. */
  claims(who: Person, clientId = CLIENT.id, nonce = "nonce"): Record<string, unknown> {
    const at = Math.floor(Date.now() / 1000);
    return {
      iss: "https://accounts.google.com",
      azp: clientId,
      aud: clientId,
      ...who,
      nonce,
      iat: at,
      exp: at + 3600,
    };
  }

  /**
   * The person chose this account on the page the browser was sent to: what Google sends the
   * browser back with.
   */
  approve(address: string, who: Person): { state: string; code: string } {
    const url = new URL(address);
    const asked = url.searchParams;
    if (`${url.origin}${url.pathname}` !== this.discovery.authorization_endpoint)
      throw new Error("the browser was not sent to Google");
    for (const name of ["client_id", "redirect_uri", "state", "nonce", "code_challenge"])
      if (!asked.get(name)) throw new Error(`the address names no ${name}`);
    if (asked.get("response_type") !== "code" || asked.get("code_challenge_method") !== "S256")
      throw new Error("not the code flow with PKCE");
    const code = randomToken();
    this.#codes.set(code, {
      person: who,
      clientId: asked.get("client_id") as string,
      redirectUri: asked.get("redirect_uri") as string,
      challenge: asked.get("code_challenge") as string,
      nonce: asked.get("nonce") as string,
    });
    return { state: asked.get("state") as string, code };
  }

  network = async (input: string, init?: RequestInit): Promise<Response> => {
    this.asked.push(input);
    if (input === "https://accounts.google.com/.well-known/openid-configuration")
      return answer(this.discovery);
    if (input === this.discovery.jwks_uri) {
      const jwk = (await crypto.subtle.exportKey("jwk", this.#keys.publicKey)) as JsonWebKey;
      return answer({ keys: [{ ...jwk, kid: this.kid, use: "sig", alg: "RS256" }] });
    }
    if (input === this.discovery.token_endpoint && init?.method === "POST") {
      const form = new URLSearchParams(String(init.body));
      this.lastExchange = form;
      if (form.get("client_id") !== CLIENT.id || form.get("client_secret") !== CLIENT.secret)
        return answer({ error: "invalid_client" }, 401);
      const approved = this.#codes.get(form.get("code") ?? "");
      // A code is good for one exchange, whatever comes of it.
      this.#codes.delete(form.get("code") ?? "");
      if (
        !approved ||
        form.get("grant_type") !== "authorization_code" ||
        form.get("redirect_uri") !== approved.redirectUri ||
        (await challengeOf(form.get("code_verifier") ?? "")) !== approved.challenge
      )
        return answer({ error: "invalid_grant" }, 400);
      const claims = this.claims(approved.person, approved.clientId, approved.nonce);
      return answer({
        access_token: randomToken(),
        expires_in: 3599,
        scope: "openid https://www.googleapis.com/auth/userinfo.email",
        token_type: "Bearer",
        id_token: await this.sign(this.alter ? this.alter(claims) : claims),
      });
    }
    return answer({ error: "not found" }, 404);
  };
}

/** One browser: the cookies it holds, sent with each call and kept from each answer. */
export class Browser {
  cookies = new Map<string, string>();

  /** `session` is a session cookie as the helpers give it: `__Host-session=…`. */
  constructor(session?: string) {
    if (session) this.keep(session);
  }

  keep(cookie: string) {
    const [pair = ""] = cookie.split(";");
    const at = pair.indexOf("=");
    const name = pair.slice(0, at).trim();
    const value = pair.slice(at + 1).trim();
    if (value === "" || /max-age=0\b/i.test(cookie)) this.cookies.delete(name);
    else this.cookies.set(name, value);
  }

  get session(): string | undefined {
    const value = this.cookies.get("__Host-session");
    return value && `__Host-session=${value}`;
  }

  #header() {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  async #call(path: string, init: RequestInit): Promise<Response> {
    const cookie = this.#header();
    const response = await call(path, { ...init, ...(cookie ? { cookie } : {}) }, googleEnv());
    for (const set of response.headers.getSetCookie()) this.keep(set);
    return response;
  }

  get(path: string) {
    return this.#call(path, {});
  }

  post(path: string, body: unknown) {
    return this.#call(path, { method: "POST", body: JSON.stringify(body) });
  }

  delete(path: string) {
    return this.#call(path, { method: "DELETE" });
  }
}

/** What a round trip came to: where the browser was sent, and the word in `?google=`. */
export interface Back {
  response: Response;
  url: URL;
  outcome: string | null;
}

/** Sends the browser back from Google to the API, as Google does. */
export async function comeBack(
  browser: Browser,
  returned: { state: string; code?: string; error?: string },
): Promise<Back> {
  const query = new URLSearchParams(returned as Record<string, string>);
  const response = await browser.get(`/auth/google/callback?${query}`);
  if (response.status !== 302) throw new Error(`the callback answered ${response.status}`);
  const url = new URL(response.headers.get("Location") ?? "");
  return { response, url, outcome: url.searchParams.get("google") };
}

/** A whole round trip: the app is asked, the person chooses `who` at Google, and comes back. */
export async function roundTrip(
  google: StandInGoogle,
  browser: Browser,
  start: Record<string, unknown>,
  who: Person,
): Promise<Back> {
  const started = await browser.post("/auth/google/start", start);
  if (started.status !== 200)
    throw new Error(`the start answered ${started.status}: ${await started.text()}`);
  const { url } = (await started.json()) as { url: string };
  return comeBack(browser, google.approve(url, who));
}
