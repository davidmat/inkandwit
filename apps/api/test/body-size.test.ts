/**
 * How large a request's body may be (decision 1491): every route of the contract
 * answers 413 for a body past its own cap, by the length it says and by counting one that says
 * none, before the route does any work.
 */
import { env } from "cloudflare:test";
import { CONTRACT } from "@library/schema/contract";
import { MAX_PAGE_HTML } from "@library/schema/inline";
import { beforeAll, describe, expect, it } from "vitest";
import {
  bodyCap,
  cappedBytes,
  LARGE_BODIES,
  MAX_BODY,
  OPEN_BODY,
  TOO_LARGE,
} from "../src/body-size";
import { sha256Hex } from "../src/util";
import { call, createUser, queued } from "./helpers";

/** A body that says no length, made as it is read, and how much of it was. */
function unsaid(bytes: number) {
  const chunk = new Uint8Array(64 * 1024).fill(32);
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= bytes) return controller.close();
      sent += chunk.byteLength;
      controller.enqueue(chunk);
    },
  });
  return { body, read: () => sent };
}

describe("a request's body", () => {
  let cookie: string;
  let id: string;
  beforeAll(async () => {
    ({ id, cookie } = await createUser("Sends much"));
  });
  const taking = CONTRACT.filter((op) => op.method !== "get");
  const at = (path: string) => path.replace(/\{\w+\}/g, "x");

  it("is refused by the length it says at every route", async () => {
    queued.length = 0;
    // The landing page's form counts its own (`requestInvite`).
    for (const op of taking.filter((one) => one.id !== "requestInvite")) {
      const method = op.method.toUpperCase();
      const answer = await call(at(op.path), {
        method,
        cookie,
        body: "{}",
        headers: { "Content-Length": String(bodyCap(method, at(op.path)) + 1) },
      });
      expect(answer.status, op.id).toBe(413);
      expect(await answer.json(), op.id).toEqual({ error: TOO_LARGE });
      // The web app can read why.
      expect(answer.headers.get("Access-Control-Allow-Origin"), op.id).toBe(env.WEB_ORIGIN);
    }
    expect(queued).toEqual([]);
    const items = await env.DB.prepare("SELECT COUNT(*) AS n FROM items WHERE user_id = ?")
      .bind(id)
      .first<{ n: number }>();
    expect(items?.n).toBe(0);
  });

  it("is counted when it says no length, and read no further than the cap", async () => {
    for (const op of taking.filter((one) => one.id !== "requestInvite" && one.id !== "upload")) {
      const method = op.method.toUpperCase();
      const cap = bodyCap(method, at(op.path));
      // The largest is tried below, once.
      if (cap > 2 * MAX_BODY) continue;
      const much = unsaid(cap * 4);
      // The one route that looks at its query before its body.
      const query = op.id === "importSources" ? "?kind=feed" : "";
      const answer = await call(at(op.path) + query, { method, cookie, body: much.body });
      expect(answer.status, op.id).toBe(413);
      expect(much.read(), op.id).toBeLessThan(cap + 256 * 1024);
    }
    const past = unsaid(bodyCap("POST", "/items") + MAX_BODY);
    const page = await call("/items", { method: "POST", cookie, body: past.body });
    expect(page.status).toBe(413);
  });

  it("is not read at all for somebody who is not signed in", async () => {
    const much = unsaid(8 * MAX_BODY);
    const answer = await call("/notes", { method: "POST", body: much.body });
    expect(answer.status).toBe(401);
    expect(much.read()).toBeLessThan(MAX_BODY);
  });

  it("is a few thousand bytes at a door anybody can knock at", () => {
    for (const op of taking.filter((one) => one.auth === false && one.id !== "requestInvite"))
      expect(bodyCap(op.method.toUpperCase(), op.path), op.id).toBe(OPEN_BODY);
    expect(OPEN_BODY).toBeLessThan(20_000);
    // And each route named as taking more is one there is.
    const routes = new Set(
      CONTRACT.map((op) => `${op.method.toUpperCase()} ${op.path.replace(/\{(\w+)\}/g, ":$1")}`),
    );
    expect(Object.keys(LARGE_BODIES).filter((route) => !routes.has(route))).toEqual([]);
  });

  it("of an honest size is taken, said or not: a small one, and the largest page with a key", async () => {
    const url = (name: string) => `https://example.com/${name}-${crypto.randomUUID()}`;
    const small = new Response(JSON.stringify({ url: url("small") })).body;
    expect((await call("/items", { method: "POST", cookie, body: small })).status).toBe(202);
    const html = `<html><body><p>${"a".repeat(MAX_PAGE_HTML - 40)}</p></body></html>`;
    expect(html.length).toBeLessThanOrEqual(MAX_PAGE_HTML);
    const saved = await call("/items", {
      method: "POST",
      cookie,
      body: JSON.stringify({ url: url("large"), html }),
      headers: { "Idempotency-Key": crypto.randomUUID() },
    });
    expect(saved.status).toBe(202);
    queued.length = 0;
  });

  it("of a page in a script of three bytes a character is taken, at the most characters", async () => {
    const html = `<html><body><p>${"字".repeat(MAX_PAGE_HTML - 40)}</p></body></html>`;
    const body = JSON.stringify({ url: `https://example.com/cjk-${crypto.randomUUID()}`, html });
    const bytes = new TextEncoder().encode(body);
    expect(bytes.byteLength).toBeGreaterThan(2 * MAX_PAGE_HTML);
    const saved = await call("/items", {
      method: "POST",
      cookie,
      body: bytes,
      headers: { "Content-Length": String(bytes.byteLength) },
    });
    expect(saved.status).toBe(202);
    queued.length = 0;
  });
});

describe("the bytes of a body", () => {
  it("are put together whole, and given up past the limit", async () => {
    const request = () =>
      new Request("https://api.test/", { method: "POST", body: "twelve bytes" });
    expect(new TextDecoder().decode((await cappedBytes(request(), 12)) ?? undefined)).toBe(
      "twelve bytes",
    );
    expect(await cappedBytes(request(), 11)).toBeNull();
  });

  it("are hashed where they are, without a copy", async () => {
    const bytes = new TextEncoder().encode("a page");
    const real = crypto.subtle.digest.bind(crypto.subtle);
    const given: unknown[] = [];
    crypto.subtle.digest = (algorithm, data) => {
      given.push(data);
      return real(algorithm, data);
    };
    try {
      expect(await sha256Hex(bytes)).toBe(await sha256Hex("a page"));
      expect(await sha256Hex(bytes.buffer as ArrayBuffer)).toBe(await sha256Hex("a page"));
    } finally {
      crypto.subtle.digest = real;
    }
    expect(given[0]).toBe(bytes);
  });
});
