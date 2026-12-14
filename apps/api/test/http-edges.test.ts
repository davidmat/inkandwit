/** Upload names and byte ranges of stored files (#264). */
import { env } from "cloudflare:test";
import { SaveResponse } from "@library/schema";
import { describe, expect, it } from "vitest";
import { samplePaper } from "../../../packages/extractor/test/make-pdf";
import { call, createUser, drainQueue } from "./helpers";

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
