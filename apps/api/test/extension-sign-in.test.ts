/**
 * How the Chrome extension signs in without a host permission (decision 507): the hand-off page,
 * the one-time code, the extension's own session as a bearer token, and the CORS headers its
 * requests now need.
 */
import { env } from "cloudflare:test";
import {
  EXTENSION_CONNECTED_MESSAGE,
  EXTENSION_SIGN_IN_MESSAGE,
  ExtensionConnections,
  ExtensionSession,
  Me,
  SaveResponse,
} from "@library/schema";
import { CONTRACT } from "@library/schema/contract";
import { describe, expect, it } from "vitest";
import extensionApi from "../../extension/src/api.ts?raw";
import { EXTENSION_ROUTES, NOT_FOR_EXTENSION } from "../src/extension-routes";
import { CODE_TTL_MS, EXTENSION_SESSION_TTL_MS } from "../src/extension-sign-in";
import { call, createUser, testEnv, WEB_ORIGIN } from "./helpers";

const EXTENSION = env.EXTENSION_ORIGINS.split(",")[0] as string;
const EXTENSION_ID = EXTENSION.replace("chrome-extension://", "");
const STORE_ID = "abcdefghijklmnopabcdefghijklmnop";
const STORE = `chrome-extension://${STORE_ID}`;
const OTHER = "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
/** The API as deployed once the store item's ID is configured (the type has the empty default). */
const withStore = { ...testEnv, EXTENSION_STORE_ID: STORE_ID } as unknown as Env;

const handOff = (cookie?: string, id = EXTENSION_ID, environment = testEnv) =>
  call(
    `/extension-sign-in?extension=${id}`,
    { redirect: "manual", ...(cookie ? { cookie } : {}) },
    environment,
  );

/** The code on the hand-off page, and the origin the page posts it to. */
async function codeFrom(response: Response): Promise<{ code: string; target: string }> {
  expect(response.status).toBe(200);
  const html = await response.text();
  const posted = html.match(/postMessage\((\{.*?\}), ("chrome-extension:\/\/[a-p]{32}")\)/);
  if (!posted) throw new Error("the page posts no code");
  const message = JSON.parse(posted[1] as string) as { type: string; code: string };
  expect(message.type).toBe(EXTENSION_SIGN_IN_MESSAGE);
  return { code: message.code, target: JSON.parse(posted[2] as string) as string };
}

const exchange = (code: string, origin = EXTENSION, environment = testEnv) =>
  call(
    "/extension/sessions",
    { method: "POST", headers: { Origin: origin }, body: JSON.stringify({ code }) },
    environment,
  );

/** Connects the extension for a user and returns its token. */
async function connect(cookie: string): Promise<string> {
  const { code } = await codeFrom(await handOff(cookie));
  const response = await exchange(code);
  expect(response.status).toBe(201);
  return ExtensionSession.parse(await response.json()).token;
}

const asExtension = (token: string, init: RequestInit = {}) =>
  call("/me", {
    ...init,
    headers: { Origin: EXTENSION, Authorization: `Bearer ${token}`, ...init.headers },
  });

describe("the extension's sign-in hand-off", () => {
  it("gives a signed-in owner a page that posts a one-time code to that extension only", async () => {
    const { cookie } = await createUser();
    const response = await handOff(cookie);
    const { code, target } = await codeFrom(response);
    expect(target).toBe(EXTENSION);
    expect(code.length).toBeGreaterThan(30);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
    const csp = response.headers.get("Content-Security-Policy") ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain("unsafe-inline");
  });

  it("says that the extension is connected only once the extension has said so (#780)", async () => {
    const { cookie } = await createUser();
    const html = await (await handOff(cookie)).text();
    // What is written as the code is handed over promises nothing; "connected" is in the answer.
    const [answered, handed] = html.split("window.opener.postMessage(");
    expect(handed).not.toContain("The extension is connected");
    expect(answered).toContain(`event.origin !== "${EXTENSION}"`);
    expect(answered).toContain(EXTENSION_CONNECTED_MESSAGE);
    expect(answered).toContain("The extension is connected. This tab closes by itself.");
  });

  it("sends a signed-out owner to the web app's sign-in, which comes back", async () => {
    const response = await handOff();
    expect(response.status).toBe(302);
    const signIn = new URL(response.headers.get("Location") ?? "");
    expect(signIn.origin).toBe(WEB_ORIGIN);
    const back = new URL(signIn.searchParams.get("continue") ?? "");
    expect(back.pathname).toBe("/extension-sign-in");
    expect(back.searchParams.get("extension")).toBe(EXTENSION_ID);
  });

  it("refuses an extension the API does not know", async () => {
    const { cookie } = await createUser();
    expect((await handOff(cookie, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")).status).toBe(400);
    expect((await handOff(cookie, "not-an-id")).status).toBe(400);
    expect((await handOff(cookie, "")).status).toBe(400);
    // The web app is an allowed origin, but it is no extension.
    expect((await handOff(cookie, new URL(WEB_ORIGIN).host)).status).toBe(400);
  });

  it("knows the Chrome Web Store item once its ID is configured", async () => {
    const { cookie } = await createUser();
    expect((await handOff(cookie, STORE_ID)).status).toBe(400);
    const { code, target } = await codeFrom(await handOff(cookie, STORE_ID, withStore));
    expect(target).toBe(STORE);
    // The code is for the store item: the unpacked extension cannot use it.
    expect((await exchange(code, EXTENSION, withStore)).status).toBe(403);
  });
});

describe("the code", () => {
  it("is exchanged once for a session that lasts half a year", async () => {
    const { id, cookie } = await createUser();
    const { code } = await codeFrom(await handOff(cookie));
    const before = Date.now();
    const response = await exchange(code);
    expect(response.status).toBe(201);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const session = ExtensionSession.parse(await response.json());
    expect(session.expiresAt).toBeGreaterThanOrEqual(before + EXTENSION_SESSION_TTL_MS);
    expect(Me.parse(await (await asExtension(session.token)).json()).id).toBe(id);
    expect((await exchange(code)).status).toBe(403);
  });

  it("is refused from another origin, and is spent by the attempt", async () => {
    const { cookie } = await createUser();
    const first = await codeFrom(await handOff(cookie));
    expect((await exchange(first.code, WEB_ORIGIN)).status).toBe(403);
    expect((await exchange(first.code, OTHER)).status).toBe(403);
    const second = await codeFrom(await handOff(cookie));
    // An extension the API knows, but not the one the code was made for.
    expect((await exchange(second.code, STORE, withStore)).status).toBe(403);
    expect((await exchange(second.code)).status).toBe(403);
  });

  it("is refused after two minutes, and when it is not a code", async () => {
    const { id, cookie } = await createUser();
    const { code } = await codeFrom(await handOff(cookie));
    await env.DB.prepare("UPDATE extension_sign_ins SET expires_at = ? WHERE user_id = ?")
      .bind(Date.now() - 1, id)
      .run();
    expect((await exchange(code)).status).toBe(403);
    expect((await exchange("x".repeat(43))).status).toBe(403);
    expect((await exchange("short")).status).toBe(400);
    expect(CODE_TTL_MS).toBe(120_000);
  });

  it("is kept only as a hash", async () => {
    const { id, cookie } = await createUser();
    const { code } = await codeFrom(await handOff(cookie));
    const row = await env.DB.prepare("SELECT code_hash FROM extension_sign_ins WHERE user_id = ?")
      .bind(id)
      .first<{ code_hash: string }>();
    expect(row?.code_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row?.code_hash).not.toBe(code);
  });
});

describe("the extension's session", () => {
  it("saves to the owner's library with the token and no cookie", async () => {
    const { cookie } = await createUser();
    const token = await connect(cookie);
    const saved = await call("/items", {
      method: "POST",
      headers: { Origin: EXTENSION, Authorization: `Bearer ${token}` },
      body: JSON.stringify({ url: "https://example.com/saved-with-a-token" }),
    });
    expect(saved.status).toBe(202);
    const { id } = SaveResponse.parse(await saved.json());
    expect((await call(`/items/${id}`, { cookie })).status).toBe(200);
  });

  it("works only as a bearer token, and the web app's session only as a cookie", async () => {
    const { cookie } = await createUser();
    const token = await connect(cookie);
    const web = cookie.split("=").slice(1).join("=");
    expect((await call("/me", { cookie: cookie.replace(web, token) })).status).toBe(401);
    expect((await asExtension(web)).status).toBe(401);
    expect((await asExtension("not-a-token")).status).toBe(401);
    // A token that is not valid is not rescued by a cookie that is.
    expect((await asExtension("x".repeat(43), { cookie } as RequestInit)).status).toBe(401);
  });

  it("ends when the extension disconnects, and only that session", async () => {
    const { cookie } = await createUser();
    const [one, two] = [await connect(cookie), await connect(cookie)];
    const ended = await call("/extension/sessions", {
      method: "DELETE",
      headers: { Origin: EXTENSION, Authorization: `Bearer ${one}` },
    });
    expect(ended.status).toBe(204);
    expect((await asExtension(one)).status).toBe(401);
    expect((await asExtension(two)).status).toBe(200);
    expect((await call("/me", { cookie })).status).toBe(200);
  });

  it("is listed in Membership, and disconnected there, one at a time (#240)", async () => {
    const { cookie } = await createUser();
    const before = Date.now();
    const [one, two] = [await connect(cookie), await connect(cookie)];
    const listed = ExtensionConnections.parse(
      await (await call("/membership/extensions", { cookie })).json(),
    );
    expect(listed.connections).toHaveLength(2);
    for (const connection of listed.connections) {
      expect(connection.id).toMatch(/^[0-9a-f]{16}$/);
      expect(connection.connectedAt).toBeGreaterThanOrEqual(before);
      expect(connection.expiresAt).toBe(connection.connectedAt + EXTENSION_SESSION_TTL_MS);
      // Nothing of the token itself.
      expect([one, two].some((token) => token.includes(connection.id))).toBe(false);
    }
    const [first, second] = listed.connections;
    // An extension's own session can neither list nor end the others.
    for (const [path, method] of [
      ["/membership/extensions", "GET"],
      [`/membership/extensions/${second?.id}`, "DELETE"],
    ] as const)
      expect(
        (
          await call(path, {
            method,
            headers: { Origin: EXTENSION, Authorization: `Bearer ${one}` },
          })
        ).status,
      ).toBe(403);
    const removed = await call(`/membership/extensions/${first?.id}`, { method: "DELETE", cookie });
    expect(removed.status).toBe(200);
    expect(ExtensionConnections.parse(await removed.json()).connections).toEqual([second]);
    // Exactly one of the two extensions is signed out; the web app is not.
    const statuses = [(await asExtension(one)).status, (await asExtension(two)).status].sort();
    expect(statuses).toEqual([200, 401]);
    expect((await call("/me", { cookie })).status).toBe(200);
    // Gone, or never a connection: not found.
    for (const id of [first?.id, "nothex", "0".repeat(64)])
      expect(
        (await call(`/membership/extensions/${id}`, { method: "DELETE", cookie })).status,
      ).toBe(404);
  });

  it("opens the routes the extension uses and no other (#782)", async () => {
    const { cookie } = await createUser();
    const token = await connect(cookie);
    const ask = (method: string, path: string) =>
      call(path, {
        method,
        headers: { Origin: EXTENSION, Authorization: `Bearer ${token}` },
        ...(method === "GET" ? {} : { body: "{}" }),
      });
    const allowed = new Set<string>(EXTENSION_ROUTES);
    for (const op of CONTRACT.filter((op) => op.auth !== false)) {
      const method = op.method.toUpperCase();
      const answer = await ask(method, op.path.replace(/\{\w+\}/g, "x"));
      const body = await answer.text();
      const refused = answer.status === 403 && body.includes(NOT_FOR_EXTENSION);
      expect(refused, op.id).toBe(
        !allowed.delete(`${method} ${op.path.replace(/\{(\w+)\}/g, ":$1")}`),
      );
    }
    // Every route on the list is one the contract has.
    expect([...allowed]).toEqual([]);
    // The refusal is no end of the session, and the iPhone app's and the web app's stay whole.
    expect((await asExtension(token)).status).toBe(200);
    expect((await call("/shelves", { cookie })).status).toBe(200);
  });

  it("holds the list to what the extension calls (#782)", () => {
    const calls = [...extensionApi.matchAll(/client\.(GET|POST|PUT|PATCH|DELETE)\(\s*"([^"]+)"/g)]
      .map(([, method, path = ""]) => `${method} ${path.replace(/\{(\w+)\}/g, ":$1")}`)
      .filter((route) => !route.endsWith(" /extension/sessions"));
    // Each call is written out, so none can be missed here.
    expect(extensionApi.match(/\bclient\.(?:GET|POST|PUT|PATCH|DELETE)\b/g)?.length).toBe(
      calls.length + 2,
    );
    expect(calls.length).toBeGreaterThan(10);
    expect(
      calls.filter((route) => !(EXTENSION_ROUTES as readonly string[]).includes(route)),
    ).toEqual([]);
  });

  it("stops after it expires", async () => {
    const { id, cookie } = await createUser();
    const token = await connect(cookie);
    await env.DB.prepare(
      "UPDATE sessions SET expires_at = ? WHERE user_id = ? AND client = 'extension'",
    )
      .bind(Date.now() - 1, id)
      .run();
    expect((await asExtension(token)).status).toBe(401);
  });
});

describe("cross-origin requests", () => {
  const preflight = (origin: string, environment = testEnv) =>
    call(
      "/items",
      {
        method: "OPTIONS",
        headers: {
          Origin: origin,
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "authorization,content-type",
        },
      },
      environment,
    );

  it("lets the extension and the web app call the API, with the Authorization header", async () => {
    for (const origin of [EXTENSION, WEB_ORIGIN]) {
      const response = await preflight(origin);
      expect(response.status, origin).toBe(204);
      expect(response.headers.get("Access-Control-Allow-Origin")).toBe(origin);
      expect(response.headers.get("Access-Control-Allow-Headers")).toContain("authorization");
      expect(response.headers.get("Vary")).toContain("Origin");
    }
    const { cookie } = await createUser();
    const answer = await asExtension(await connect(cookie));
    expect(answer.headers.get("Access-Control-Allow-Origin")).toBe(EXTENSION);
  });

  it("gives no other origin the headers, the store item only when configured", async () => {
    for (const origin of [OTHER, STORE, "https://evil.test"])
      expect(
        (await preflight(origin)).headers.get("Access-Control-Allow-Origin"),
        origin,
      ).toBeNull();
    const configured = await preflight(STORE, withStore);
    expect(configured.headers.get("Access-Control-Allow-Origin")).toBe(STORE);
  });
});
