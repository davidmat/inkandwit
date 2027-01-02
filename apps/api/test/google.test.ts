/**
 * Signing in with Google (milestone 19, criterion 9; docs/accounts.md, decisions 816 to 818):
 * the round trip and what keeps it from harm, a new account from an invite, Google as a way to
 * sign in that a member adds and removes, the check a change asks for, and the admin's switch.
 * Google is answered by the stand-in in `google.ts`.
 */
import { env } from "cloudflare:test";
import { SignInOffer, SignInWays, WAYS_FRESH_MINUTES } from "@library/schema";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as changes from "../src/admin";
import type { Actor } from "../src/admin-audit";
import { forgetSessions } from "../src/auth";
import { GOOGLE_SETTING, GoogleError, googleSignIn, personOf } from "../src/google";
import { FLOW_MS, GOOGLE_COOKIE, NOT_AN_ADMINS_WAY } from "../src/google-sign-in";
import { runJob } from "../src/jobs";
import { changeMember, leave } from "../src/members";
import { GOOGLE_AGAIN, PASSKEY_AGAIN } from "../src/sign-in-ways";
import { newId, randomToken, sha256Hex } from "../src/util";
import { SoftwareAuthenticator } from "./authenticator";
import {
  Browser,
  CLIENT,
  comeBack,
  googleEnv,
  type Person,
  person,
  roundTrip,
  StandInGoogle,
} from "./google";
import {
  API,
  call,
  cookieFrom,
  createInvite,
  createUser,
  settleBackground,
  testEnv,
  WEB_ORIGIN,
} from "./helpers";
import { mailTo, tokenIn } from "./mail";
import { EVERYTHING, openEverything } from "./opened";

const EXTENSION = env.EXTENSION_ORIGINS.split(",")[0] as string;
const address = (name: string) => `${name}-${newId().toLowerCase()}@example.test`;
const MINUTE = 60_000;

let google: StandInGoogle;

const turn = (on: boolean | null) =>
  on === null
    ? env.DB.prepare("DELETE FROM portal_settings WHERE key = ?").bind(GOOGLE_SETTING).run()
    : env.DB.prepare(
        `INSERT INTO portal_settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
        .bind(GOOGLE_SETTING, on ? "1" : "0", Date.now())
        .run();

beforeAll(async () => {
  google = await StandInGoogle.open();
  // The first account of an environment is its admin: the members of these tests are not it.
  await admin();
});
beforeEach(async () => {
  await turn(true);
  google.alter = null;
});
afterAll(async () => {
  google.close();
  await turn(null);
});

type Challenge = { challengeId: string; options: { challenge: string; user: { id: string } } };

/** A member with a passkey that checked its user: an account as the invite page makes one. */
async function join(name: string) {
  const authenticator = new SoftwareAuthenticator(WEB_ORIGIN);
  const post = (path: string, body: unknown) =>
    call(path, { method: "POST", body: JSON.stringify(body) });
  const start = await post("/auth/register/options", { token: await createInvite(), name });
  const { challengeId, options } = (await start.json()) as Challenge;
  const registered = await post("/auth/register/verify", {
    challengeId,
    response: await authenticator.register(options),
    name,
  });
  const { id } = (await registered.json()) as { id: string };
  return { id, browser: new Browser(cookieFrom(registered)), authenticator };
}

/** A member whose account was made with Google, and signs in with nothing else. */
async function joinWithGoogle(name: string, who: Person = person(name.toLowerCase())) {
  const browser = new Browser();
  const back = await roundTrip(
    google,
    browser,
    { purpose: "register", token: await createInvite(), name },
    who,
  );
  expect(back.outcome).toBeNull();
  const me = (await (await browser.get("/me")).json()) as { id: string };
  return { id: me.id, browser, who };
}

/** A member with a passkey who then added a Google account in Membership. */
async function joinWithBoth(name: string) {
  const member = await join(name);
  const who = person(name.toLowerCase());
  const back = await roundTrip(google, member.browser, { purpose: "add" }, who);
  expect(back.outcome).toBe("added");
  return { ...member, who };
}

const ways = async (browser: Browser) =>
  SignInWays.parse(await (await browser.get("/membership/ways")).json());

const identityOf = (userId: string) =>
  env.DB.prepare("SELECT subject, label, last_used_at FROM identities WHERE user_id = ?")
    .bind(userId)
    .first<{ subject: string; label: string | null; last_used_at: number | null }>();

/** Makes every check a member's sessions gave older than a change allows. */
const stale = (userId: string) =>
  env.DB.prepare("UPDATE sessions SET passkey_at = ?1, google_at = ?1 WHERE user_id = ?2")
    .bind(Date.now() - (WAYS_FRESH_MINUTES + 1) * MINUTE, userId)
    .run();

async function admin(): Promise<Actor & { browser: Browser }> {
  const user = await createUser("Owner");
  await env.DB.prepare("UPDATE users SET admin = 1 WHERE id = ?").bind(user.id).run();
  return { id: user.id, name: "Owner", via: "portal", browser: new Browser(user.cookie) };
}

describe("an ID token", () => {
  const read = (token: unknown, nonce = "nonce") => personOf(token, { clientId: CLIENT.id, nonce });

  it("names the person by Google's id, with the address as a label only when confirmed", async () => {
    const ada = person("ada");
    expect(await read(await google.sign(google.claims(ada)))).toEqual({
      subject: ada.sub,
      label: ada.email,
    });
    // Google sends `email_verified` as a word at times.
    expect(
      await read(await google.sign(google.claims({ ...ada, email_verified: "true" }))),
    ).toMatchObject({ label: ada.email });
    // An address Google did not confirm is not shown as the account's, and one is lower-cased.
    expect(await read(await google.sign(google.claims({ ...ada, email_verified: false })))).toEqual(
      { subject: ada.sub, label: null },
    );
    expect(
      await read(await google.sign(google.claims({ ...ada, email: "Ada.L@Gmail.test" }))),
    ).toMatchObject({ label: "ada.l@gmail.test" });
    expect(await read(await google.sign(google.claims({ sub: ada.sub })))).toEqual({
      subject: ada.sub,
      label: null,
    });
  });

  it("is refused unless Google signed it, for this app, for this round trip, a moment ago", async () => {
    const who = person();
    const good = google.claims(who);
    const refused = async (token: unknown, nonce?: string) =>
      expect(read(token, nonce)).rejects.toBeInstanceOf(GoogleError);

    await refused(undefined);
    await refused("not.a.token");
    await refused("a.b");
    // Signed by somebody else's key under Google's key id, and under an id Google does not list.
    const other = await StandInGoogle.keys();
    await refused(await google.sign(good, { key: other.privateKey }));
    await refused(await google.sign(good, { key: other.privateKey, kid: "unknown-key" }));
    // Not signed at all, or with a shared secret.
    const [head, body] = (await google.sign(good, { alg: "none" })).split(".");
    await refused(`${head}.${body}.`);
    await refused(await google.sign(good, { alg: "HS256" }));
    // The claims changed after signing.
    const signed = (await google.sign(good)).split(".");
    const forged = btoa(JSON.stringify({ ...good, sub: "another" }))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replaceAll("=", "");
    await refused(`${signed[0]}.${forged}.${signed[2]}`);
    // From another issuer, for another app, too old, for another round trip, naming nobody.
    await refused(await google.sign({ ...good, iss: "https://accounts.example.test" }));
    await refused(await google.sign({ ...good, aud: "another-app.apps.googleusercontent.test" }));
    await refused(await google.sign({ ...good, aud: [CLIENT.id, "another-app"] }));
    await refused(await google.sign({ ...good, exp: Math.floor(Date.now() / 1000) - 1 }));
    await refused(await google.sign({ ...good, exp: undefined }));
    await refused(await google.sign(good), "another-nonce");
    await refused(await google.sign({ ...good, nonce: undefined }));
    await refused(await google.sign({ ...good, sub: "" }));
    await refused(await google.sign({ ...good, sub: 12345 }));
    // And the good one is read.
    expect(await read(await google.sign(good))).toMatchObject({ subject: who.sub });
  });
});

describe("whether Google is offered", () => {
  const offer = async (environment: Env) =>
    SignInOffer.parse(await (await call("/auth/ways", {}, environment)).json());

  it("is off without a client, off until the admin turns it on, and then on", async () => {
    // No client: nothing in the portal's settings turns it on.
    expect(await googleSignIn(testEnv)).toBe("unset");
    expect(await offer(testEnv)).toEqual({ google: false, password: false, signUp: false });
    const start = await call("/auth/google/start", {
      method: "POST",
      body: JSON.stringify({ purpose: "sign-in" }),
    });
    expect(start.status).toBe(403);
    // A client, and no word from the admin yet: off.
    await turn(null);
    expect(await googleSignIn(googleEnv())).toBe("off");
    expect(await offer(googleEnv())).toEqual({ google: false, password: false, signUp: false });
    expect((await new Browser().post("/auth/google/start", { purpose: "sign-in" })).status).toBe(
      403,
    );
    await turn(false);
    expect(await offer(googleEnv())).toEqual({ google: false, password: false, signUp: false });
    await turn(true);
    expect(await googleSignIn(googleEnv())).toBe("on");
    expect(await offer(googleEnv())).toEqual({ google: true, password: false, signUp: false });
    // Half a client is none.
    expect(await googleSignIn({ ...googleEnv(), GOOGLE_CLIENT_SECRET: " " })).toBe("unset");
  });
});

describe("a round trip to Google", () => {
  it("sends the browser to Google with what Google asks for, and nothing of the member", async () => {
    const browser = new Browser();
    const started = await browser.post("/auth/google/start", { purpose: "sign-in" });
    expect(started.status).toBe(200);
    const url = new URL(((await started.json()) as { url: string }).url);
    expect(`${url.origin}${url.pathname}`).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    const asked = Object.fromEntries(url.searchParams);
    expect(asked).toMatchObject({
      client_id: CLIENT.id,
      response_type: "code",
      scope: "openid email",
      redirect_uri: `${API}/auth/google/callback`,
      code_challenge_method: "S256",
      prompt: "select_account",
    });
    expect(Object.keys(asked).sort()).toEqual([
      "client_id",
      "code_challenge",
      "code_challenge_method",
      "nonce",
      "prompt",
      "redirect_uri",
      "response_type",
      "scope",
      "state",
    ]);
    for (const name of ["state", "nonce", "code_challenge"])
      expect(asked[name]?.length, name).toBeGreaterThanOrEqual(43);
    // The browser holds a cookie only it has; the state and the cookie are stored as hashes.
    const binder = browser.cookies.get(GOOGLE_COOKIE) as string;
    expect(binder).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(started.headers.get("Set-Cookie")).toMatch(/HttpOnly/i);
    expect(started.headers.get("Set-Cookie")).toMatch(/Secure/i);
    expect(started.headers.get("Set-Cookie")).toMatch(/SameSite=Lax/i);
    const flow = await env.DB.prepare("SELECT * FROM sign_in_flows WHERE state_hash = ?")
      .bind(await sha256Hex(asked.state as string))
      .first<Record<string, unknown>>();
    expect(flow).toMatchObject({
      binder_hash: await sha256Hex(binder),
      purpose: "sign-in",
      user_id: null,
    });
    expect(JSON.stringify(flow)).not.toContain(asked.state);
    expect(JSON.stringify(flow)).not.toContain(binder);
    expect(Number(flow?.expires_at)).toBeLessThanOrEqual(Date.now() + FLOW_MS);
  });

  it("refuses a request it cannot read", async () => {
    const browser = new Browser();
    for (const body of [null, {}, { purpose: "sign-up" }, { purpose: "sign-in", continue: 1 }])
      expect((await browser.post("/auth/google/start", body)).status, JSON.stringify(body)).toBe(
        400,
      );
  });

  it("signs a member in to the account their Google account opens", async () => {
    const ada = await joinWithBoth("Ada");
    const browser = new Browser();
    const back = await roundTrip(google, browser, { purpose: "sign-in" }, ada.who);
    expect(back.url.href).toBe(`${WEB_ORIGIN}/`);
    expect(back.response.headers.get("Cache-Control")).toBe("no-store");
    expect(back.response.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(await (await browser.get("/me")).json()).toMatchObject({ id: ada.id });
    // The secret went to Google with the code and the verifier, and nowhere else.
    expect(google.lastExchange?.get("client_secret")).toBe(CLIENT.secret);
    expect(google.lastExchange?.get("grant_type")).toBe("authorization_code");
    // The session says Google began it: no passkey checked who is using it.
    const mine = await env.DB.prepare(
      "SELECT passkey_at, google_at FROM sessions WHERE token_hash = ?",
    )
      .bind(await sha256Hex((browser.session ?? "").replace("__Host-session=", "")))
      .first<{ passkey_at: number | null; google_at: number | null }>();
    expect(mine?.passkey_at).toBeNull();
    expect(mine?.google_at).toBeGreaterThan(Date.now() - MINUTE);
    expect((await identityOf(ada.id))?.last_used_at).toBeGreaterThan(Date.now() - MINUTE);
  });

  it("goes on to the hand-off the sign-in card was asked for", async () => {
    const bo = await joinWithGoogle("Bo");
    const back = await roundTrip(
      google,
      new Browser(),
      { purpose: "sign-in", continue: "/assistant-sign-in?request=abc" },
      bo.who,
    );
    expect(back.url.origin).toBe(WEB_ORIGIN);
    expect(back.url.pathname).toBe("/");
    expect(back.url.searchParams.get("continue")).toBe("/assistant-sign-in?request=abc");
    expect(back.outcome).toBeNull();
  });

  it("follows the address Google shows for the account, and matches on Google's id alone", async () => {
    const cy = await joinWithGoogle("Cy");
    expect((await identityOf(cy.id))?.label).toBe(cy.who.email);
    // The same Google account under a new address still opens the account.
    const renamed = { ...cy.who, email: person("renamed").email };
    const browser = new Browser();
    expect((await roundTrip(google, browser, { purpose: "sign-in" }, renamed)).outcome).toBeNull();
    expect(await (await browser.get("/me")).json()).toMatchObject({ id: cy.id });
    expect((await identityOf(cy.id))?.label).toBe(renamed.email);
    // An unconfirmed address leaves the label as it was.
    await roundTrip(
      google,
      new Browser(),
      { purpose: "sign-in" },
      { ...renamed, email: "other@gmail.test", email_verified: false },
    );
    expect((await identityOf(cy.id))?.label).toBe(renamed.email);

    // Another Google account that shows a member's address, even the account's confirmed one,
    // opens nothing.
    const dee = await join("Dee");
    const to = address("dee");
    await env.DB.prepare("UPDATE users SET email = ?, email_verified_at = ? WHERE id = ?")
      .bind(to, Date.now(), dee.id)
      .run();
    const stranger = new Browser();
    const impostor = { sub: person().sub, email: to, email_verified: true };
    expect((await roundTrip(google, stranger, { purpose: "sign-in" }, impostor)).outcome).toBe(
      "unknown",
    );
    expect(stranger.session).toBeUndefined();
    const sameLabel = { sub: person().sub, email: renamed.email, email_verified: true };
    expect((await roundTrip(google, stranger, { purpose: "sign-in" }, sameLabel)).outcome).toBe(
      "unknown",
    );
    expect(stranger.session).toBeUndefined();
  });

  it("answers one return, in the browser that began it, within ten minutes", async () => {
    const eve = await joinWithGoogle("Eve");
    const begin = async (browser: Browser) => {
      const started = await browser.post("/auth/google/start", { purpose: "sign-in" });
      return google.approve(((await started.json()) as { url: string }).url, eve.who);
    };

    // A second return with the same state finds nothing, even with a new code.
    const browser = new Browser();
    const returned = await begin(browser);
    expect((await comeBack(browser, returned)).outcome).toBeNull();
    const again = new Browser();
    again.cookies.set(GOOGLE_COOKIE, browser.cookies.get(GOOGLE_COOKIE) as string);
    expect((await comeBack(again, returned)).outcome).toBe("failed");
    expect(again.session).toBeUndefined();

    // A link to the callback opened in another browser signs nobody in: that browser holds no
    // cookie of the round trip, or its own. And the round trip is over for the first one too.
    const attacker = new Browser();
    const theirs = await begin(attacker);
    const victim = new Browser();
    expect((await comeBack(victim, theirs)).outcome).toBe("failed");
    expect(victim.session).toBeUndefined();
    await begin(victim);
    const more = await begin(attacker);
    expect((await comeBack(victim, more)).outcome).toBe("failed");
    expect(victim.session).toBeUndefined();
    expect((await comeBack(attacker, theirs)).outcome).toBe("failed");

    // Two tabs of one browser share its cookie, and each finishes.
    const tabs = new Browser();
    const first = await begin(tabs);
    const second = await begin(tabs);
    expect((await comeBack(tabs, second)).outcome).toBeNull();
    expect((await comeBack(tabs, first)).outcome).toBeNull();

    // Too late.
    const slow = new Browser();
    const late = await begin(slow);
    await env.DB.prepare("UPDATE sign_in_flows SET expires_at = ? WHERE state_hash = ?")
      .bind(Date.now() - 1, await sha256Hex(late.state))
      .run();
    expect((await comeBack(slow, late)).outcome).toBe("failed");
    expect(slow.session).toBeUndefined();

    // A state nobody made, and none.
    expect((await comeBack(slow, { state: randomToken(), code: "code" })).outcome).toBe("failed");
    const none = await slow.get("/auth/google/callback?code=code");
    expect(new URL(none.headers.get("Location") ?? "").searchParams.get("google")).toBe("failed");
  });

  it("forgets a round trip that was given up, by the removals step", async () => {
    const dee = await joinWithGoogle("Dee");
    const start = async () => {
      const started = await new Browser().post("/auth/google/start", { purpose: "sign-in" });
      const address = ((await started.json()) as { url: string }).url;
      return sha256Hex(google.approve(address, dee.who).state);
    };
    const held = (hash: string) =>
      env.DB.prepare("SELECT 1 AS found FROM sign_in_flows WHERE state_hash = ?")
        .bind(hash)
        .first();
    const given = await start();
    const open = await start();
    await env.DB.prepare("UPDATE sign_in_flows SET expires_at = ? WHERE state_hash = ?")
      .bind(Date.now() - 1, given)
      .run();

    const counts = await runJob(testEnv, "removals", false);
    expect(counts.trips).toBeGreaterThanOrEqual(1);
    expect(await held(given)).toBeNull();
    // One still within its 10 minutes is left for whoever comes back with it.
    expect(await held(open)).not.toBeNull();
  });

  it("signs nobody in when the person turned back, the code is not Google's, or the token is wrong", async () => {
    const fay = await joinWithGoogle("Fay");
    const begin = async (browser: Browser) => {
      const started = await browser.post("/auth/google/start", { purpose: "sign-in" });
      return google.approve(((await started.json()) as { url: string }).url, fay.who);
    };
    const failed = async (browser: Browser, returned: Parameters<typeof comeBack>[1]) => {
      expect((await comeBack(browser, returned)).outcome).toBe("failed");
      expect(browser.session).toBeUndefined();
    };
    // Google's "access_denied", and a return with no code.
    let browser = new Browser();
    await failed(browser, { state: (await begin(browser)).state, error: "access_denied" });
    browser = new Browser();
    await failed(browser, { state: (await begin(browser)).state });
    // A code Google never gave.
    browser = new Browser();
    await failed(browser, { state: (await begin(browser)).state, code: randomToken() });
    // A code from another round trip: its verifier is not this one's.
    browser = new Browser();
    const one = await begin(browser);
    const two = await begin(browser);
    await failed(browser, { state: one.state, code: two.code });
    // A token made for another round trip, for another app, or too old.
    for (const alter of [
      (claims: Record<string, unknown>) => ({ ...claims, nonce: "another" }),
      (claims: Record<string, unknown>) => ({ ...claims, aud: "another-app" }),
      (claims: Record<string, unknown>) => ({ ...claims, iss: "https://accounts.example.test" }),
      (claims: Record<string, unknown>) => ({ ...claims, exp: 1 }),
    ]) {
      google.alter = alter;
      browser = new Browser();
      await failed(browser, await begin(browser));
    }
    google.alter = null;
    browser = new Browser();
    expect((await comeBack(browser, await begin(browser))).outcome).toBeNull();
  });

  it("stops when Google is turned off, also for a round trip under way", async () => {
    const gil = await joinWithGoogle("Gil");
    const browser = new Browser();
    const started = await browser.post("/auth/google/start", { purpose: "sign-in" });
    const returned = google.approve(((await started.json()) as { url: string }).url, gil.who);
    await turn(false);
    expect((await comeBack(browser, returned)).outcome).toBe("off");
    expect(browser.session).toBeUndefined();
    // The session that was open stays open: an account is shut by pausing it.
    expect((await gil.browser.get("/me")).status).toBe(200);
  });

  it("sends nothing anywhere but to Google, whatever a discovery document says", async () => {
    const kept = { ...google.discovery };
    try {
      for (const [name, value] of [
        ["token_endpoint", "https://oauth2.example.test/token"],
        ["authorization_endpoint", "http://accounts.google.com/o/oauth2/v2/auth"],
        ["jwks_uri", "https://www.googleapis.com.example.test/certs"],
      ] as const) {
        google.discovery = { ...kept, [name]: value };
        // What was learned from the Google before is forgotten with it.
        google.close();
        google = await StandInGoogle.open();
        google.discovery = { ...kept, [name]: value };
        const started = await new Browser().post("/auth/google/start", { purpose: "sign-in" });
        expect(started.status, name).toBe(502);
        expect(google.asked.every((asked) => !asked.includes("example.test"))).toBe(true);
      }
    } finally {
      google.close();
      google = await StandInGoogle.open();
    }
  });

  it("opens no account that is paused or closed, and lets a member keep one they deleted", async () => {
    const owner = await admin();
    const hal = await joinWithGoogle("Hal");
    expect(await changeMember(env.DB, owner, "pause", hal.id)).toMatchObject({ state: "paused" });
    forgetSessions();
    let browser = new Browser();
    let back = await roundTrip(google, browser, { purpose: "sign-in" }, hal.who);
    expect(back.outcome).toBe("paused");
    expect(back.url.searchParams.get("until")).toBeNull();
    expect(browser.session).toBeUndefined();
    // Asking to keep it changes nothing for an account the admin paused or closed.
    back = await roundTrip(google, browser, { purpose: "sign-in", keepAccount: true }, hal.who);
    expect(back.outcome).toBe("paused");

    expect(await changeMember(env.DB, owner, "resume", hal.id)).toMatchObject({ state: "open" });
    expect(await changeMember(env.DB, owner, "remove", hal.id)).toMatchObject({
      state: "leaving",
    });
    forgetSessions();
    back = await roundTrip(google, browser, { purpose: "sign-in", keepAccount: true }, hal.who);
    expect(back.outcome).toBe("closed");
    expect(back.url.searchParams.get("until")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(browser.session).toBeUndefined();

    // A member who deleted their own account is told the day, and keeps it by asking to.
    const ivy = await joinWithGoogle("Ivy");
    const left = await leave(env.DB, ivy.id);
    forgetSessions();
    browser = new Browser();
    back = await roundTrip(google, browser, { purpose: "sign-in" }, ivy.who);
    expect(back.outcome).toBe("deleted");
    expect(back.url.searchParams.get("until")).toBe(
      new Date((left as { removalAt: number }).removalAt).toISOString().slice(0, 10),
    );
    expect(browser.session).toBeUndefined();
    back = await roundTrip(google, browser, { purpose: "sign-in", keepAccount: true }, ivy.who);
    expect(back.outcome).toBeNull();
    expect(await (await browser.get("/me")).json()).toMatchObject({ id: ivy.id });
    // A paused account cannot begin a round trip from its session either.
    expect((await hal.browser.post("/auth/google/start", { purpose: "check" })).status).toBe(401);
  });
});

describe("a new account with Google", () => {
  it("is made from an invite, with Google as its way to sign in", async () => {
    const who = person("jo");
    const invited = address("jo");
    const token = randomToken();
    const inviteId = newId();
    // An invite that was e-mailed: its address is the new member's, confirmed.
    await env.DB.prepare(
      "INSERT INTO invites (id, token_hash, email, sent_at, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
      .bind(inviteId, await sha256Hex(token), invited, Date.now(), Date.now(), Date.now() + 1e8)
      .run();
    const browser = new Browser();
    const back = await roundTrip(
      google,
      browser,
      { purpose: "register", token, name: " Jo " },
      who,
    );
    expect(back.url.href).toBe(`${WEB_ORIGIN}/`);
    const me = (await (await browser.get("/me")).json()) as { id: string; name: string };
    expect(me.name).toBe("Jo");
    const account = await env.DB.prepare(
      "SELECT email, email_verified_at, admin, invite_id, invites_granted FROM users WHERE id = ?",
    )
      .bind(me.id)
      .first<Record<string, unknown>>();
    // The account's address is the invite's, never the one Google shows.
    expect(account).toMatchObject({ email: invited, admin: 0, invite_id: inviteId });
    expect(account?.email_verified_at).not.toBeNull();
    expect(account?.invites_granted).toBe(3);
    expect(await identityOf(me.id)).toMatchObject({ subject: who.sub, label: who.email });
    const invite = await env.DB.prepare("SELECT used_by FROM invites WHERE id = ?")
      .bind(inviteId)
      .first<{ used_by: string }>();
    expect(invite?.used_by).toBe(me.id);
    const listed = await ways(browser);
    expect(listed).toMatchObject({
      passkeys: [],
      google: { label: who.email },
      googleOffered: true,
      check: "google",
    });
    // And it signs in from then on.
    const later = new Browser();
    expect((await roundTrip(google, later, { purpose: "sign-in" }, who)).outcome).toBeNull();
    expect(await (await later.get("/me")).json()).toMatchObject({ id: me.id });
  });

  it("needs an invite that still works, and a name", async () => {
    const browser = new Browser();
    const start = (body: Record<string, unknown>) =>
      browser.post("/auth/google/start", { purpose: "register", ...body });
    expect((await start({ name: "Kai" })).status).toBe(403);
    expect((await start({ token: randomToken(), name: "Kai" })).status).toBe(403);
    expect((await start({ token: await createInvite(-1), name: "Kai" })).status).toBe(403);
    expect((await start({ token: await createInvite() })).status).toBe(400);
    expect((await start({ token: await createInvite(), name: "   " })).status).toBe(400);
    // A link that names an account adds a passkey to it; it makes no account and adds no Google.
    const member = await createUser("Kit");
    const link = await createInvite(3600_000, member.id);
    expect((await start({ token: link, name: "Kit" })).status).toBe(403);
    expect(await identityOf(member.id)).toBeNull();
  });

  it("makes no account when the invite was used meanwhile, and one account when it is used twice", async () => {
    const token = await createInvite();
    const first = new Browser();
    const second = new Browser();
    const begin = async (browser: Browser, name: string, who: Person) => {
      const started = await browser.post("/auth/google/start", {
        purpose: "register",
        token,
        name,
      });
      expect(started.status).toBe(200);
      return google.approve(((await started.json()) as { url: string }).url, who);
    };
    const one = await begin(first, "Lea", person("lea"));
    const two = await begin(second, "Lou", person("lou"));
    expect((await comeBack(first, one)).outcome).toBeNull();
    const late = await comeBack(second, two);
    expect(late.outcome).toBe("invite");
    expect(second.session).toBeUndefined();
    const made = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM users WHERE invite_id = (SELECT id FROM invites WHERE token_hash = ?)",
    )
      .bind(await sha256Hex(token))
      .first<{ n: number }>();
    expect(made?.n).toBe(1);
  });

  it("is not made before the environment has its admin, whose account opens with a passkey only", async () => {
    // The first account becomes the admin. The files share one database, so the admins the
    // other tests made step aside for a moment.
    const { results } = await env.DB.prepare("SELECT id FROM users WHERE admin = 1").all<{
      id: string;
    }>();
    await env.DB.prepare("UPDATE users SET admin = 0 WHERE admin = 1").run();
    try {
      const token = await createInvite();
      const refused = await new Browser().post("/auth/google/start", {
        purpose: "register",
        token,
        name: "First",
      });
      expect(refused.status).toBe(403);
      // And a round trip that was under way when the last admin went makes none either.
      await env.DB.prepare("UPDATE users SET admin = 1 WHERE id = ?").bind(results[0]?.id).run();
      const browser = new Browser();
      const started = await browser.post("/auth/google/start", {
        purpose: "register",
        token,
        name: "First",
      });
      const who = person("first");
      const returned = google.approve(((await started.json()) as { url: string }).url, who);
      await env.DB.prepare("UPDATE users SET admin = 0 WHERE admin = 1").run();
      expect((await comeBack(browser, returned)).outcome).toBe("failed");
      expect(browser.session).toBeUndefined();
      const made = await env.DB.prepare("SELECT COUNT(*) AS n FROM identities WHERE subject = ?")
        .bind(who.sub)
        .first<{ n: number }>();
      expect(made?.n).toBe(0);
    } finally {
      for (const { id } of results)
        await env.DB.prepare("UPDATE users SET admin = 1 WHERE id = ?").bind(id).run();
    }
  });

  it("signs in to the account a Google account already opens, and leaves the invite unused", async () => {
    const mia = await joinWithGoogle("Mia");
    const token = await createInvite();
    const browser = new Browser();
    const back = await roundTrip(
      google,
      browser,
      { purpose: "register", token, name: "Mia again" },
      mia.who,
    );
    expect(back.outcome).toBe("member");
    expect(await (await browser.get("/me")).json()).toMatchObject({ id: mia.id, name: "Mia" });
    const invite = await env.DB.prepare("SELECT used_at FROM invites WHERE token_hash = ?")
      .bind(await sha256Hex(token))
      .first<{ used_at: number | null }>();
    expect(invite?.used_at).toBeNull();
  });
});

describe("Google as a way to sign in, in Membership", () => {
  it("is added by a member whose passkey was checked a moment ago, and told to the address", async () => {
    const ned = await join("Ned");
    const to = address("ned");
    await env.DB.prepare("UPDATE users SET email = ?, email_verified_at = ? WHERE id = ?")
      .bind(to, Date.now(), ned.id)
      .run();
    expect(await ways(ned.browser)).toMatchObject({
      google: null,
      googleOffered: true,
      check: "passkey",
    });
    const who = person("ned");
    const back = await roundTrip(google, ned.browser, { purpose: "add" }, who);
    expect(back.outcome).toBe("added");
    expect(back.url.href).toBe(`${WEB_ORIGIN}/membership?section=account&google=added`);
    const listed = await ways(ned.browser);
    expect(listed.google).toMatchObject({ label: who.email, lastUsedAt: null });
    // The passkey stays the check, and the list shows nothing of Google's id.
    expect(listed.check).toBe("passkey");
    expect(JSON.stringify(listed)).not.toContain(who.sub);
    await settleBackground();
    expect(mailTo(to)?.text).toContain("A Google account was added as a way to sign in");
    // It signs in; a second one cannot be added beside it.
    const other = new Browser();
    expect((await roundTrip(google, other, { purpose: "sign-in" }, who)).outcome).toBeNull();
    expect(await (await other.get("/me")).json()).toMatchObject({ id: ned.id });
    expect((await ned.browser.post("/auth/google/start", { purpose: "add" })).status).toBe(409);
  });

  it("is not added by a session that is merely open, by the extension, or by nobody", async () => {
    const oli = await join("Oli");
    await stale(oli.id);
    const refused = await oli.browser.post("/auth/google/start", { purpose: "add" });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: PASSKEY_AGAIN });
    expect((await new Browser().post("/auth/google/start", { purpose: "add" })).status).toBe(401);
    expect((await new Browser().post("/auth/google/start", { purpose: "check" })).status).toBe(401);
    // The extension's own session is no web session.
    const extension = randomToken();
    await env.DB.prepare(
      "INSERT INTO sessions (token_hash, user_id, client, passkey_at, created_at, expires_at) VALUES (?, ?, 'extension', ?, ?, ?)",
    )
      .bind(await sha256Hex(extension), oli.id, Date.now(), Date.now(), Date.now() + 3600_000)
      .run();
    const fromExtension = await call(
      "/auth/google/start",
      {
        method: "POST",
        body: JSON.stringify({ purpose: "add" }),
        headers: { Origin: EXTENSION, Authorization: `Bearer ${extension}` },
      },
      googleEnv(),
    );
    expect(fromExtension.status).toBe(401);
    expect(await identityOf(oli.id)).toBeNull();
  });

  it("is not added with a passkey made by a link by e-mail, while that is held", async () => {
    const ivy = await join("Ivy");
    const hold = (until: number) =>
      env.DB.prepare("UPDATE credentials SET held_until = ? WHERE user_id = ?")
        .bind(until, ivy.id)
        .run();
    await hold(Date.now() + 60 * MINUTE);
    const start = await ivy.browser.post("/auth/google/start", { purpose: "add" });
    expect(start.status).toBe(409);
    expect(((await start.json()) as { error: string }).error).toContain(
      "cannot add a Google account",
    );
    expect(await identityOf(ivy.id)).toBeNull();
    await hold(Date.now() - 1);
    const back = await roundTrip(google, ivy.browser, { purpose: "add" }, person("ivy"));
    expect(back.outcome).toBe("added");
  });

  it("goes on confirming a change for an account with nothing else, while a passkey made by a link by e-mail is held", async () => {
    const una = await joinWithGoogle("Una");
    const to = address("una");
    await env.DB.prepare("UPDATE users SET email = ?, email_verified_at = ? WHERE id = ?")
      .bind(to, Date.now(), una.id)
      .run();
    const post = (path: string, body: unknown) =>
      call(path, { method: "POST", body: JSON.stringify(body) });
    expect((await post("/auth/recover", { email: to })).status).toBe(202);
    await settleBackground();
    const made = new SoftwareAuthenticator(WEB_ORIGIN);
    const start = await post("/auth/register/options", { token: tokenIn(mailTo(to)) });
    const { challengeId, options } = (await start.json()) as Challenge;
    const added = await post("/auth/register/verify", {
      challengeId,
      response: await made.register(options),
    });
    expect(added.status).toBe(200);
    await settleBackground();

    // The session that passkey began is asked for the passkey, and is held.
    const held = new Browser(cookieFrom(added));
    expect((await ways(held)).check).toBe("passkey");
    const refused = [
      await held.delete("/membership/google"),
      await held.post("/auth/google/start", { purpose: "add" }),
      await held.post("/membership/email", { email: address("elsewhere") }),
    ];
    expect(refused.map(({ status }) => status)).toEqual([409, 409, 409]);
    expect(await identityOf(una.id)).not.toBeNull();

    // The member signs in with Google, and a change asks for Google, a moment ago.
    const hers = new Browser();
    await roundTrip(google, hers, { purpose: "sign-in" }, una.who);
    const listed = await ways(hers);
    expect(listed.check).toBe("google");
    const path = `/membership/passkeys/${encodeURIComponent(listed.passkeys[0]?.id as string)}`;
    await stale(una.id);
    const early = await hers.delete(path);
    expect(early.status).toBe(403);
    expect(await early.json()).toEqual({ error: GOOGLE_AGAIN });
    expect((await roundTrip(google, hers, { purpose: "check" }, una.who)).outcome).toBe("checked");
    const removed = await hers.delete(path);
    expect(removed.status).toBe(200);
    expect(SignInWays.parse(await removed.json())).toMatchObject({ passkeys: [], check: "google" });
    forgetSessions();
    expect((await held.get("/me")).status).toBe(401);
    const again = (await (await post("/auth/sign-in/options", {})).json()) as Challenge;
    const opened = await post("/auth/sign-in/verify", {
      challengeId: again.challengeId,
      response: await made.signIn(again.options),
    });
    expect(opened.status).toBe(401);
    await settleBackground();
  });

  it("does not confirm a change once a passkey of the account is not held", async () => {
    const vic = await joinWithBoth("Vic");
    const hold = (until: number | null) =>
      env.DB.prepare("UPDATE credentials SET held_until = ? WHERE user_id = ?")
        .bind(until, vic.id)
        .run();
    const other = new Browser();
    await roundTrip(google, other, { purpose: "sign-in" }, vic.who);
    await roundTrip(google, other, { purpose: "check" }, vic.who);
    const change = () => other.post("/membership/passkeys/options", {});
    await hold(Date.now() + 60 * MINUTE);
    expect((await change()).status).toBe(200);
    for (const over of [Date.now() - 1, null]) {
      await hold(over);
      expect((await ways(other)).check).toBe("passkey");
      const refused = await change();
      expect(refused.status).toBe(403);
      expect(await refused.json()).toEqual({ error: PASSKEY_AGAIN });
    }
  });

  it("is not added when the check went stale while the member was at Google", async () => {
    const zed = await join("Zed");
    const who = person("zed");
    const started = await zed.browser.post("/auth/google/start", { purpose: "add" });
    const returned = google.approve(((await started.json()) as { url: string }).url, who);
    // The round trip may take ten minutes, and the check was nearly ten minutes old at its start.
    await stale(zed.id);
    const back = await comeBack(zed.browser, returned);
    expect(back.outcome).toBe("failed");
    expect(await identityOf(zed.id)).toBeNull();
    // Nothing counts as a check either: the next try asks for the passkey first.
    const refused = await zed.browser.post("/auth/google/start", { purpose: "add" });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: PASSKEY_AGAIN });
  });

  it("finishes only in the session that began it, and never takes another member's Google account", async () => {
    const pat = await join("Pat");
    const who = person("pat");
    const started = await pat.browser.post("/auth/google/start", { purpose: "add" });
    const returned = google.approve(((await started.json()) as { url: string }).url, who);
    // The same browser, signed in to another account meanwhile: nothing is added to either.
    const quin = await join("Quin");
    const swapped = new Browser(quin.browser.session);
    swapped.cookies.set(GOOGLE_COOKIE, pat.browser.cookies.get(GOOGLE_COOKIE) as string);
    expect((await comeBack(swapped, returned)).outcome).toBe("failed");
    expect(await identityOf(pat.id)).toBeNull();
    expect(await identityOf(quin.id)).toBeNull();
    // Signed out meanwhile: nothing either, and no session is begun.
    const again = await pat.browser.post("/auth/google/start", { purpose: "add" });
    const second = google.approve(((await again.json()) as { url: string }).url, who);
    const signedOut = new Browser();
    signedOut.cookies.set(GOOGLE_COOKIE, pat.browser.cookies.get(GOOGLE_COOKIE) as string);
    expect((await comeBack(signedOut, second)).outcome).toBe("failed");
    expect(signedOut.session).toBeUndefined();
    expect(await identityOf(pat.id)).toBeNull();

    // A Google account that opens another member's account is not moved, and stays theirs.
    const rae = await joinWithGoogle("Rae");
    const taken = await roundTrip(google, pat.browser, { purpose: "add" }, rae.who);
    expect(taken.outcome).toBe("taken");
    expect(await identityOf(pat.id)).toBeNull();
    const still = new Browser();
    await roundTrip(google, still, { purpose: "sign-in" }, rae.who);
    expect(await (await still.get("/me")).json()).toMatchObject({ id: rae.id });
  });

  it("is removed while a passkey remains, which ends the account's other sessions", async () => {
    const sam = await joinWithBoth("Sam");
    const to = address("sam");
    await env.DB.prepare("UPDATE users SET email = ?, email_verified_at = ? WHERE id = ?")
      .bind(to, Date.now(), sam.id)
      .run();
    const withGoogle = new Browser();
    await roundTrip(google, withGoogle, { purpose: "sign-in" }, sam.who);
    expect((await withGoogle.get("/me")).status).toBe(200);
    // The session Google began cannot remove anything: the passkey is this account's check.
    const byGoogle = await withGoogle.delete("/membership/google");
    expect(byGoogle.status).toBe(403);
    expect(await byGoogle.json()).toEqual({ error: PASSKEY_AGAIN });
    // Nor can a session whose passkey check is old.
    await stale(sam.id);
    expect((await sam.browser.delete("/membership/google")).status).toBe(403);
    await env.DB.prepare("UPDATE sessions SET passkey_at = ? WHERE user_id = ? AND token_hash = ?")
      .bind(
        Date.now(),
        sam.id,
        await sha256Hex((sam.browser.session ?? "").replace("__Host-session=", "")),
      )
      .run();
    const open = await openEverything(sam.id);
    const removed = await sam.browser.delete("/membership/google");
    expect(removed.status).toBe(200);
    expect(SignInWays.parse(await removed.json())).toMatchObject({ google: null });
    expect(await open()).toEqual([]);
    forgetSessions();
    expect((await withGoogle.get("/me")).status).toBe(401);
    expect((await sam.browser.get("/me")).status).toBe(200);
    await settleBackground();
    expect(mailTo(to)?.text).toContain("The Google account that signed in to your Ink & Wit");
    // It opens nothing any more, and there is nothing left to remove.
    const gone = new Browser();
    expect((await roundTrip(google, gone, { purpose: "sign-in" }, sam.who)).outcome).toBe(
      "unknown",
    );
    expect((await sam.browser.delete("/membership/google")).status).toBe(404);
  });

  it("is never removed when it is the only way in, and a last passkey goes only while it stays", async () => {
    const tess = await joinWithGoogle("Tess");
    const only = await tess.browser.delete("/membership/google");
    expect(only.status).toBe(409);
    expect(await identityOf(tess.id)).not.toBeNull();

    // With a Google account beside it, the last passkey can go: Google is then the check.
    const uma = await joinWithBoth("Uma");
    const passkey = (await ways(uma.browser)).passkeys[0]?.id as string;
    const removed = await uma.browser.delete(`/membership/passkeys/${encodeURIComponent(passkey)}`);
    expect(removed.status).toBe(200);
    expect(SignInWays.parse(await removed.json())).toMatchObject({ passkeys: [], check: "google" });
    expect((await uma.browser.delete("/membership/google")).status).toBe(409);
  });
});

describe("the check a change asks for", () => {
  it("is the passkey while the account has one: a Google session changes nothing", async () => {
    const vic = await joinWithBoth("Vic");
    const withGoogle = new Browser();
    await roundTrip(google, withGoogle, { purpose: "sign-in" }, vic.who);
    // Signed in with Google a moment ago, and still: no passkey, no address, no removal.
    const listed = (await ways(withGoogle)).passkeys;
    const passkey = listed[0]?.id as string;
    // Nor is the passkey marked as the one this session began with (#947).
    expect(listed.map((way) => way.current)).toEqual([false]);
    for (const response of [
      await withGoogle.post("/membership/passkeys/options", {}),
      await withGoogle.post("/membership/email", { email: address("vic") }),
      await withGoogle.delete(`/membership/passkeys/${encodeURIComponent(passkey)}`),
      await withGoogle.delete("/membership/google"),
    ]) {
      expect(response.status).toBe(403);
      expect(((await response.json()) as { error: string }).error).toMatch(/passkey again/);
    }
    // A round trip to Google does not count as the check either.
    const back = await roundTrip(google, withGoogle, { purpose: "check" }, vic.who);
    expect(back.outcome).toBe("checked");
    expect((await withGoogle.post("/membership/passkeys/options", {})).status).toBe(403);
    expect((await ways(withGoogle)).passkeys).toHaveLength(1);
  });

  it("is Google for an account that signs in with nothing else", async () => {
    const wes = await joinWithGoogle("Wes");
    // Signed in a moment ago: a change is taken.
    expect((await wes.browser.post("/membership/passkeys/options", {})).status).toBe(200);
    await stale(wes.id);
    const refused = await wes.browser.post("/membership/passkeys/options", {});
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: GOOGLE_AGAIN });
    const email = await wes.browser.post("/membership/email", { email: address("wes") });
    expect(email.status).toBe(403);
    expect(((await email.json()) as { error: string }).error).toMatch(/Google again/);

    // Another Google account than the one that opens this account is no check.
    const other = await roundTrip(google, wes.browser, { purpose: "check" }, person("other"));
    expect(other.outcome).toBe("other");
    expect((await wes.browser.post("/membership/passkeys/options", {})).status).toBe(403);
    // The account's own is, in the session that asked, for ten minutes.
    const back = await roundTrip(google, wes.browser, { purpose: "check" }, wes.who);
    expect(back.outcome).toBe("checked");
    expect(back.url.href).toBe(`${WEB_ORIGIN}/membership?section=account&google=checked`);
    expect((await wes.browser.post("/membership/passkeys/options", {})).status).toBe(200);
    expect((await wes.browser.post("/membership/email", { email: address("wes") })).status).toBe(
      202,
    );
    // Another session of the account was not checked by it.
    const elsewhere = new Browser();
    await roundTrip(google, elsewhere, { purpose: "sign-in" }, wes.who);
    await env.DB.prepare("UPDATE sessions SET google_at = ? WHERE user_id = ? AND token_hash = ?")
      .bind(
        Date.now() - (WAYS_FRESH_MINUTES + 1) * MINUTE,
        wes.id,
        await sha256Hex((elsewhere.session ?? "").replace("__Host-session=", "")),
      )
      .run();
    expect((await elsewhere.post("/membership/passkeys/options", {})).status).toBe(403);
    // A member with a passkey and no Google account has nothing to check with Google.
    const xan = await join("Xan");
    expect((await xan.browser.post("/auth/google/start", { purpose: "check" })).status).toBe(409);
  });
});

describe("an admin's account", () => {
  it("is opened by a passkey only: Google is not offered, added, or a way in", async () => {
    const owner = await admin();
    await env.DB.prepare("UPDATE sessions SET passkey_at = ? WHERE user_id = ?")
      .bind(Date.now(), owner.id)
      .run();
    expect((await ways(owner.browser)).googleOffered).toBe(false);
    for (const purpose of ["add", "check"]) {
      const refused = await owner.browser.post("/auth/google/start", { purpose });
      expect(refused.status, purpose).toBe(403);
      expect(await refused.json()).toEqual({ error: NOT_AN_ADMINS_WAY });
    }
    // An account that became an admin's after it was given a Google account is not opened by it.
    const yan = await joinWithGoogle("Yan");
    await env.DB.prepare("UPDATE users SET admin = 1 WHERE id = ?").bind(yan.id).run();
    const browser = new Browser();
    expect((await roundTrip(google, browser, { purpose: "sign-in" }, yan.who)).outcome).toBe(
      "unknown",
    );
    expect(browser.session).toBeUndefined();
    await env.DB.prepare("UPDATE users SET admin = 0 WHERE id = ?").bind(yan.id).run();
  });
});

describe("the admin's switch", () => {
  it("turns Google on only where there is a client, and records each change", async () => {
    const owner = await admin();
    await turn(null);
    // No client: it cannot be turned on, and turning it off is no error.
    expect(await changes.portalWays(testEnv)).toEqual({ google: "unset" });
    expect(await changes.setGoogle(testEnv, owner, true)).toMatchObject({ status: 409 });
    expect(await changes.setGoogle(testEnv, owner, false)).toEqual({ google: "unset" });
    await turn(null);
    // With a client it is off until turned on.
    expect(await changes.portalWays(googleEnv())).toEqual({ google: "off" });
    expect(await changes.setGoogle(googleEnv(), owner, true)).toEqual({ google: "on" });
    expect(await changes.setGoogle(googleEnv(), owner, false)).toEqual({ google: "off" });
    const { results } = await env.DB.prepare(
      "SELECT action, subject, before, after FROM admin_audit WHERE admin_id = ? ORDER BY seq",
    )
      .bind(owner.id)
      .all<{ action: string; subject: string | null; before: string; after: string }>();
    expect(results.map((row) => [row.action, row.subject, row.before, row.after])).toEqual([
      ["ways.google", null, '{"on":false}', '{"on":false}'],
      ["ways.google", null, '{"on":false}', '{"on":true}'],
      ["ways.google", null, '{"on":true}', '{"on":false}'],
    ]);
    await turn(true);
  });
});
