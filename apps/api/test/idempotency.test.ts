import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { KEEP_MS, RUNNING_MS } from "../src/idempotency";
import { Library } from "../src/library";
import { call, createUser, testEnv } from "./helpers";

async function setup() {
  const user = await createUser();
  const item = await new Library(env.DB, user.id).createItem(
    `https://example.com/idempotent/${crypto.randomUUID()}`,
  );
  return { ...user, itemId: item.id };
}

function note(cookie: string, itemId: string, key: string | null, body = "Kept once") {
  const headers: Record<string, string> = {};
  if (key !== null) headers["Idempotency-Key"] = key;
  return call("/notes", {
    method: "POST",
    cookie,
    headers,
    body: JSON.stringify({ targetType: "item", targetId: itemId, body }),
  });
}

async function notes(userId: string) {
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM notes WHERE user_id = ?")
    .bind(userId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

describe("Idempotency-Key (decision 485)", () => {
  it("refuses a change made for another account than the session's (Library-User)", async () => {
    const { id, cookie, itemId } = await setup();
    const other = await call("/notes", {
      method: "POST",
      cookie,
      headers: { "Idempotency-Key": "k-other", "Library-User": "someone-else" },
      body: JSON.stringify({ targetType: "item", targetId: itemId, body: "Not mine" }),
    });
    expect(other.status).toBe(401);
    expect(await notes(id)).toBe(0);
    const mine = await call("/notes", {
      method: "POST",
      cookie,
      headers: { "Idempotency-Key": "k-other", "Library-User": id },
      body: JSON.stringify({ targetType: "item", targetId: itemId, body: "Not mine" }),
    });
    expect(mine.status).toBe(201);
    expect(await notes(id)).toBe(1);
  });

  it("applies a change sent twice once and answers both the same", async () => {
    const { id, cookie, itemId } = await setup();
    const first = await note(cookie, itemId, "k-twice");
    const second = await note(cookie, itemId, "k-twice");
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.headers.get("Idempotent-Replayed")).toBe("true");
    expect(await second.json()).toEqual(await first.json());
    expect(await notes(id)).toBe(1);
  });

  it("applies two sent at the same moment once", async () => {
    const { id, cookie, itemId } = await setup();
    const answers = await Promise.all([
      note(cookie, itemId, "k-race"),
      note(cookie, itemId, "k-race"),
      note(cookie, itemId, "k-race"),
    ]);
    expect(await notes(id)).toBe(1);
    for (const answer of answers) {
      expect([201, 409]).toContain(answer.status);
      if (answer.status === 409) expect(answer.headers.get("Retry-After")).toBe("1");
    }
    expect(answers.some((a) => a.status === 201)).toBe(true);
  });

  it("refuses the same key with another body, method or path", async () => {
    const { id, cookie, itemId } = await setup();
    expect((await note(cookie, itemId, "k-other")).status).toBe(201);
    expect((await note(cookie, itemId, "k-other", "Another body")).status).toBe(422);
    const created = await env.DB.prepare("SELECT id FROM notes WHERE user_id = ?")
      .bind(id)
      .first<{ id: string }>();
    const patched = await call(`/notes/${created?.id}`, {
      method: "PATCH",
      cookie,
      headers: { "Idempotency-Key": "k-other" },
      body: JSON.stringify({ body: "Kept once" }),
    });
    expect(patched.status).toBe(422);
    expect(await notes(id)).toBe(1);
  });

  it("does not keep a 5xx, so the repeat runs the change", async () => {
    const { cookie } = await setup();
    const failing: Env = {
      ...testEnv,
      INGEST: {
        async send() {
          throw new Error("queue down");
        },
      } as unknown as Queue,
    };
    const save = (environment: Env) =>
      call(
        "/items",
        {
          method: "POST",
          cookie,
          headers: { "Idempotency-Key": "k-5xx" },
          body: JSON.stringify({ url: "https://example.com/idempotent-save" }),
        },
        environment,
      );
    expect((await save(failing)).status).toBe(503);
    const again = await save(testEnv);
    expect(again.status).toBe(202);
    expect(again.headers.get("Idempotent-Replayed")).toBeNull();
  });

  it("keeps a route's own refusal, without Retry-After", async () => {
    const { cookie } = await setup();
    const missing = () =>
      call("/notes/does-not-exist", {
        method: "DELETE",
        cookie,
        headers: { "Idempotency-Key": "k-404" },
      });
    const first = await missing();
    expect(first.status).toBe(404);
    const second = await missing();
    expect(second.status).toBe(404);
    expect(second.headers.get("Idempotent-Replayed")).toBe("true");
    expect(second.headers.get("Retry-After")).toBeNull();
  });

  it("keeps keys per user, and forgets them after seven days or a stuck run", async () => {
    const a = await setup();
    const b = await setup();
    expect((await note(a.cookie, a.itemId, "k-shared")).status).toBe(201);
    expect((await note(b.cookie, b.itemId, "k-shared")).status).toBe(201);
    expect(await notes(b.id)).toBe(1);

    await env.DB.prepare("UPDATE idempotency_keys SET created_at = ? WHERE user_id = ?")
      .bind(Date.now() - KEEP_MS - 1, a.id)
      .run();
    expect(
      (await note(a.cookie, a.itemId, "k-shared")).headers.get("Idempotent-Replayed"),
    ).toBeNull();
    expect(await notes(a.id)).toBe(2);

    await env.DB.prepare(
      "UPDATE idempotency_keys SET state = 'running', created_at = ? WHERE user_id = ?",
    )
      .bind(Date.now() - RUNNING_MS - 1, a.id)
      .run();
    expect((await note(a.cookie, a.itemId, "k-shared")).status).toBe(201);
    expect(await notes(a.id)).toBe(3);
  });

  it("lets a request that lost its key to a later one leave the later one's row alone", async () => {
    const { id, cookie, itemId } = await setup();
    expect((await note(cookie, itemId, "k-claim")).status).toBe(201);
    // As if a later request had claimed the key after the first ran too long.
    await env.DB.prepare(
      "UPDATE idempotency_keys SET state = 'running', claim = 'later', created_at = ? WHERE user_id = ?",
    )
      .bind(Date.now(), id)
      .run();
    const row = await env.DB.prepare(
      "SELECT state, claim FROM idempotency_keys WHERE user_id = ? AND key = 'k-claim'",
    )
      .bind(id)
      .first<{ state: string; claim: string }>();
    expect(row).toEqual({ state: "running", claim: "later" });
    // A repeat now is told to wait, and the row stays the later request's.
    const repeat = await note(cookie, itemId, "k-claim");
    expect(repeat.status).toBe(409);
    expect(
      await env.DB.prepare(
        "SELECT claim FROM idempotency_keys WHERE user_id = ? AND key = 'k-claim'",
      )
        .bind(id)
        .first<{ claim: string }>(),
    ).toEqual({ claim: "later" });
  });

  it("changes nothing for a request without the header", async () => {
    const { id, cookie, itemId } = await setup();
    await note(cookie, itemId, null);
    await note(cookie, itemId, null);
    expect(await notes(id)).toBe(2);
    const keys = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM idempotency_keys WHERE user_id = ?",
    )
      .bind(id)
      .first<{ n: number }>();
    expect(keys?.n).toBe(0);
  });

  it("counts an item opened once when it is sent twice, at the time it was opened (#803)", async () => {
    const { id, cookie, itemId } = await setup();
    const DAY = 86_400_000;
    const start = Date.now();
    const set = (touched: number) =>
      env.DB.prepare("UPDATE items SET touched_at = ? WHERE id = ?").bind(touched, itemId).run();
    await set(start - 10 * DAY);
    const opened = (key: string, age: number) =>
      call(`/items/${itemId}/opened`, {
        method: "POST",
        cookie,
        headers: { "Idempotency-Key": key, "Change-Age": String(age) },
      });
    const first = await opened("k-opened", DAY);
    expect(first.status).toBe(200);
    expect((await opened("k-opened", 2 * DAY)).headers.get("Idempotent-Replayed")).toBe("true");
    const events = async () =>
      (
        await env.DB.prepare(
          "SELECT created_at FROM events WHERE user_id = ? AND kind = 'opened' ORDER BY created_at",
        )
          .bind(id)
          .all<{ created_at: number }>()
      ).results.map((row) => row.created_at);
    expect(await events()).toHaveLength(1);
    const touched = ((await first.json()) as { touchedAt: number }).touchedAt;
    expect((await events())[0]).toBe(touched);
    expect(touched).toBeGreaterThanOrEqual(start - DAY);
    expect(touched).toBeLessThan(start - DAY + 60_000);
    // One that was opened before the last touch leaves that touch as it is.
    const late = await opened("k-opened-late", 5 * DAY);
    expect(((await late.json()) as { touchedAt: number }).touchedAt).toBe(touched);
    const kept = await env.DB.prepare("SELECT touched_at FROM items WHERE id = ?")
      .bind(itemId)
      .first<{ touched_at: number }>();
    expect(kept?.touched_at).toBe(touched);
  });

  it("prepares a key in one round trip", async () => {
    const { cookie, itemId } = await setup();
    let trips = 0;
    const real = env.DB;
    const db = new Proxy(real, {
      get(target, name) {
        if (name === "batch")
          return (statements: D1PreparedStatement[]) => {
            trips++;
            return target.batch(statements);
          };
        if (name === "prepare")
          return (sql: string) => {
            if (/idempotency_keys/.test(sql)) asked.push(sql);
            return target.prepare(sql);
          };
        const value = Reflect.get(target, name);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as D1Database;
    const asked: string[] = [];
    const answer = await call(
      `/items/${itemId}/opened`,
      { method: "POST", cookie, headers: { "Idempotency-Key": "k-trips" } },
      { ...testEnv, DB: db },
    );
    expect(answer.status).toBe(200);
    // The key's batch and the change's own, and one statement that keeps the answer.
    expect(trips).toBe(2);
    expect(asked.filter((sql) => sql.startsWith("UPDATE"))).toHaveLength(1);
    expect(asked).toHaveLength(4);
  });
});
