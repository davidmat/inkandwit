/** Upload names and byte ranges of stored files (#264). */
import { env } from "cloudflare:test";
import { SaveResponse } from "@library/schema";
import { describe, expect, it } from "vitest";
import { samplePaper } from "../../../packages/extractor/test/make-pdf";
import { servedRange } from "../src/ranges";
import { SoftwareAuthenticator } from "./authenticator";
import { call, createInvite, createUser, drainQueue, WEB_ORIGIN } from "./helpers";

async function upload(cookie: string, name: string) {
  const bytes = samplePaper();
  const response = await call(`/uploads?name=${encodeURIComponent(name)}`, {
    method: "POST",
    cookie,
    body: bytes,
    headers: { "Content-Type": "application/pdf", "Content-Length": String(bytes.byteLength) },
  });
  return { response, bytes };
}

describe("stored files", () => {
  it("takes an upload's name as it is, percent signs and all", async () => {
    const { cookie } = await createUser();
    const { response } = await upload(cookie, "100% Report a%20b.pdf");
    expect(response.status).toBe(202);
    const { id } = SaveResponse.parse(await response.json());
    const item = await env.DB.prepare("SELECT title FROM items WHERE id = ?")
      .bind(id)
      .first<{ title: string }>();
    expect(item?.title).toBe("100% Report a%20b");
    await drainQueue();
    expect(await (await call(`/items/${id}`, { cookie })).json()).toMatchObject({
      status: "ready",
    });
  });

  it("answers a request for the last bytes of a file with just those bytes", async () => {
    const { cookie } = await createUser();
    const { response, bytes } = await upload(cookie, "tail.pdf");
    const { id } = SaveResponse.parse(await response.json());
    await drainQueue();
    const tail = await call(`/items/${id}/file`, { cookie, headers: { Range: "bytes=-20" } });
    expect(tail.status).toBe(206);
    expect(tail.headers.get("Content-Range")).toBe(
      `bytes ${bytes.byteLength - 20}-${bytes.byteLength - 1}/${bytes.byteLength}`,
    );
    expect(tail.headers.get("Content-Length")).toBe("20");
    expect(new Uint8Array(await tail.arrayBuffer())).toEqual(bytes.slice(-20));
  });
});

describe("sign-in housekeeping", () => {
  it("clears expired sign-in challenges when new ones are asked for", async () => {
    await env.DB.prepare(
      "INSERT INTO auth_challenges (id, challenge, purpose, expires_at) VALUES ('stale-264', 'c', 'sign-in', 1)",
    ).run();
    expect((await call("/auth/sign-in/options", { method: "POST" })).status).toBe(200);
    const left = await env.DB.prepare(
      "SELECT id FROM auth_challenges WHERE id = 'stale-264'",
    ).first();
    expect(left).toBeNull();
  });
});

describe("the bytes of a range", () => {
  it("places an offset range and a suffix, and clamps a suffix longer than the file", () => {
    expect(servedRange(100, { offset: 30, length: 30 })).toEqual({ offset: 30, length: 30 });
    expect(servedRange(100, { offset: 90 })).toEqual({ offset: 90, length: 10 });
    expect(servedRange(100, { suffix: 20 })).toEqual({ offset: 80, length: 20 });
    expect(servedRange(100, { suffix: 500 })).toEqual({ offset: 0, length: 100 });
    expect(servedRange(100, { suffix: 0 })).toBeNull();
    expect(servedRange(100, null)).toBeNull();
  });

  it("clears expired sessions when a session starts", async () => {
    const { id } = await createUser();
    await env.DB.prepare(
      "INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES ('stale-session-264', ?, 1, 2)",
    )
      .bind(id)
      .run();
    await env.DB.prepare(
      "INSERT INTO auth_challenges (id, challenge, purpose, expires_at) VALUES ('stale-264b', 'c', 'sign-in', 1)",
    ).run();
    // A real registration starts a session through the sign-in code.
    const authenticator = new SoftwareAuthenticator(WEB_ORIGIN);
    const start = await call("/auth/register/options", {
      method: "POST",
      body: JSON.stringify({ token: await createInvite(), name: "Ada" }),
    });
    const { challengeId, options } = (await start.json()) as {
      challengeId: string;
      options: Parameters<SoftwareAuthenticator["register"]>[0];
    };
    const verified = await call("/auth/register/verify", {
      method: "POST",
      body: JSON.stringify({
        challengeId,
        response: await authenticator.register(options),
        name: "Ada",
      }),
    });
    expect(verified.status).toBe(200);
    const session = await env.DB.prepare(
      "SELECT token_hash FROM sessions WHERE token_hash = 'stale-session-264'",
    ).first();
    const challenge = await env.DB.prepare(
      "SELECT id FROM auth_challenges WHERE id = 'stale-264b'",
    ).first();
    expect(session).toBeNull();
    expect(challenge).toBeNull();
  });
});
