/**
 * How the iPhone app signs in (decision 1102): the hand-off page and its link to the app, the
 * one-time code with the secret it was made for, and the app's own session as a bearer token.
 */
import { env } from "cloudflare:test";
import { AppSession, ExtensionConnections, Me, MyInvites, SaveResponse } from "@library/schema";
import { describe, expect, it } from "vitest";
import { APP_SESSION_TTL_MS, appScheme } from "../src/app-sign-in";
import { base64url, randomToken, sha256Hex } from "../src/util";
import { call, createUser, WEB_ORIGIN } from "./helpers";

const VERIFIER = "a-secret-of-the-app-that-is-long-enough-to-be-one";
const STATE = "state-of-this-sign-in";

const challengeOf = async (verifier: string) =>
  base64url(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
  );

const handOff = async (cookie?: string, verifier = VERIFIER) =>
  call(`/app-sign-in?challenge=${await challengeOf(verifier)}&state=${STATE}`, {
    redirect: "manual",
    ...(cookie ? { cookie } : {}),
  });

async function linkFrom(response: Response): Promise<URL> {
  expect(response.status).toBe(200);
  const link = (await response.text()).match(/<a href="([^"]+)"/)?.[1];
  if (!link) throw new Error("the page has no link to the app");
  return new URL(link.replaceAll("&#38;", "&"));
}

const codeFor = async (cookie: string) =>
  (await linkFrom(await handOff(cookie))).searchParams.get("code") ?? "";

/** As the app sends it: no Origin, because it is no browser. */
const exchange = (code: string, verifier = VERIFIER) =>
  call("/app/sessions", { method: "POST", body: JSON.stringify({ code, verifier }) });

async function connect(cookie: string): Promise<string> {
  const response = await exchange(await codeFor(cookie));
  expect(response.status).toBe(201);
  return AppSession.parse(await response.json()).token;
}

const withToken = (token: string, path = "/me", init: RequestInit = {}) =>
  call(path, { ...init, headers: { Authorization: `Bearer ${token}` } });

describe("the app's sign-in hand-off", () => {
  it("gives a signed-in member a page that names them, with one link to the app", async () => {
    const { cookie } = await createUser("Ada <b>");
    const response = await handOff(cookie);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const policy = response.headers.get("Content-Security-Policy") ?? "";
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).not.toContain("script-src");
    const page = await response.clone().text();
    expect(page).toContain("Ada &#60;b&#62;");
    expect(page).not.toContain("<script");
    const link = await linkFrom(response);
    expect(link.protocol).toBe(`${appScheme(env)}:`);
    expect(link.searchParams.get("state")).toBe(STATE);
  });

  it("answers to an address of its own in each environment", () => {
    expect(appScheme({ ENVIRONMENT: "production" })).toBe("inkandwit");
    expect(appScheme({ ENVIRONMENT: "staging" })).toBe("inkandwit-staging");
  });

  it("sends a signed-out member to the web app's sign-in, which comes back", async () => {
    const response = await handOff();
    expect(response.status).toBe(302);
    const signIn = new URL(response.headers.get("Location") ?? "");
    expect(signIn.origin).toBe(WEB_ORIGIN);
    const back = new URL(signIn.searchParams.get("continue") ?? "");
    expect(back.pathname).toBe("/app-sign-in");
    expect(back.searchParams.get("challenge")).toBe(await challengeOf(VERIFIER));
  });

  it("sends somebody new to the page that makes an account, and back to the sign-in", async () => {
    const path = `/app-sign-in?challenge=${await challengeOf(VERIFIER)}&state=${STATE}`;
    const response = await call(`${path}&join=1`, { redirect: "manual" });
    expect(response.status).toBe(302);
    const signUp = new URL(response.headers.get("Location") ?? "");
    expect(signUp.origin + signUp.pathname).toBe(`${WEB_ORIGIN}/sign-up`);
    const back = new URL(signUp.searchParams.get("continue") ?? "");
    expect(back.pathname + back.search).toBe(path);
    // Signed in already, they go on to the app as anybody does.
    const { cookie } = await createUser("Ada");
    expect((await linkFrom(await call(`${path}&join=1`, { cookie }))).host).toBe("signed-in");
  });

  it("refuses an address the app did not make", async () => {
    const { cookie } = await createUser();
    const challenge = await challengeOf(VERIFIER);
    for (const query of [
      "",
      `challenge=${challenge}`,
      `state=${STATE}`,
      `challenge=short&state=${STATE}`,
      `challenge=${challenge}&state=%22%3E%3Cscript%3E`,
    ])
      expect((await call(`/app-sign-in?${query}`, { cookie })).status, query).toBe(400);
  });
});

describe("the app's code", () => {
  it("is exchanged once for a session that lasts half a year", async () => {
    const { id, cookie } = await createUser();
    const code = await codeFor(cookie);
    const before = Date.now();
    const response = await exchange(code);
    expect(response.status).toBe(201);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const session = AppSession.parse(await response.json());
    expect(session.expiresAt).toBeGreaterThanOrEqual(before + APP_SESSION_TTL_MS);
    expect(Me.parse(await (await withToken(session.token)).json()).id).toBe(id);
    expect((await exchange(code)).status).toBe(403);
  });

  it("is refused without the secret it was made for, and is spent by the attempt", async () => {
    const { cookie } = await createUser();
    const code = await codeFor(cookie);
    expect((await exchange(code, `${VERIFIER}-another`)).status).toBe(403);
    expect((await exchange(code)).status).toBe(403);
  });

  it("is refused after two minutes, for a paused account, and at the extension's door", async () => {
    const { id, cookie } = await createUser();
    const late = await codeFor(cookie);
    await env.DB.prepare("UPDATE extension_sign_ins SET expires_at = ? WHERE user_id = ?")
      .bind(Date.now() - 1, id)
      .run();
    expect((await exchange(late)).status).toBe(403);

    const other = await codeFor(cookie);
    const origin = env.EXTENSION_ORIGINS.split(",")[0] as string;
    const asExtension = await call("/extension/sessions", {
      method: "POST",
      headers: { Origin: origin },
      body: JSON.stringify({ code: other }),
    });
    expect(asExtension.status).toBe(403);

    const paused = await codeFor(cookie);
    await env.DB.prepare("UPDATE users SET paused_at = ? WHERE id = ?").bind(Date.now(), id).run();
    expect((await exchange(paused)).status).toBe(403);
  });
});

describe("the app's session", () => {
  it("saves to the member's library, and works only as a bearer token", async () => {
    const { cookie } = await createUser();
    const token = await connect(cookie);
    const saved = await call("/items", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ url: "https://example.com/saved-in-the-app" }),
    });
    expect(saved.status).toBe(202);
    const { id } = SaveResponse.parse(await saved.json());
    expect((await call(`/items/${id}`, { cookie })).status).toBe(200);
    const web = cookie.split("=").slice(1).join("=");
    expect((await call("/me", { cookie: cookie.replace(web, token) })).status).toBe(401);
    // The same token said to be the extension's is nobody's.
    expect((await withToken(token.replace("app.", ""))).status).toBe(401);
  });

  it("changes nothing of the account", async () => {
    const { cookie } = await createUser();
    const token = await connect(cookie);
    for (const [path, method] of [
      ["/membership/extensions", "GET"],
      ["/membership/export", "GET"],
      ["/membership/export/archive", "GET"],
      ["/membership/leave", "POST"],
      ["/membership/passkeys/options", "POST"],
    ] as const)
      expect(
        (await withToken(token, path, { method, ...(method === "POST" ? { body: "{}" } : {}) }))
          .status,
        path,
      ).toBe(403);
  });

  it("is listed in Membership beside the extensions, and disconnected there", async () => {
    const { cookie } = await createUser();
    const token = await connect(cookie);
    const { connections } = ExtensionConnections.parse(
      await (await call("/membership/extensions", { cookie })).json(),
    );
    expect(connections.map((c) => c.client)).toEqual(["app"]);
    const removed = await call(`/membership/extensions/${connections[0]?.id}`, {
      method: "DELETE",
      cookie,
    });
    expect(removed.status).toBe(200);
    expect((await withToken(token)).status).toBe(401);
  });

  it("ends when the app signs out, and only that session", async () => {
    const { cookie } = await createUser();
    const [one, two] = [await connect(cookie), await connect(cookie)];
    expect((await withToken(one, "/app/sessions", { method: "DELETE" })).status).toBe(204);
    expect((await withToken(one)).status).toBe(401);
    expect((await withToken(two)).status).toBe(200);
    expect((await call("/me", { cookie })).status).toBe(200);
  });

  it("sends and withdraws a member's invitation, which the extension's token cannot (decision 1452)", async () => {
    const { cookie, id } = await createUser("Invites from the phone");
    await env.DB.prepare("UPDATE users SET invites_granted = 1 WHERE id = ?").bind(id).run();
    const token = await connect(cookie);
    const ask = (bearer: string, path: string, method: string, body?: unknown) =>
      call(path, {
        method,
        headers: { Authorization: `Bearer ${bearer}` },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    const email = `from-the-phone-${id.toLowerCase()}@example.test`;
    const sent = await ask(token, "/invites", "POST", { email });
    expect(sent.status).toBe(201);
    const mine = MyInvites.parse(await sent.json());
    expect(mine).toMatchObject({ left: 0, invites: [{ email, state: "open" }] });
    const withdrawn = await ask(token, `/invites/${mine.invites[0]?.id}`, "DELETE");
    expect(MyInvites.parse(await withdrawn.json())).toMatchObject({
      left: 1,
      invites: [{ state: "withdrawn" }],
    });
    expect((await ask(token, "/librarian/runs", "GET")).status).toBe(200);

    // The same account's session as the extension holds one.
    const extension = randomToken();
    const at = Date.now();
    await env.DB.prepare(
      "INSERT INTO sessions (token_hash, user_id, created_at, expires_at, client) VALUES (?, ?, ?, ?, 'extension')",
    )
      .bind(await sha256Hex(extension), id, at, at + 60_000)
      .run();
    expect((await ask(extension, "/me", "GET")).status).toBe(200);
    expect((await ask(extension, "/invites", "POST", { email })).status).toBe(403);
  });
});
