import { env } from "cloudflare:test";
import {
  FETCH_GOOD_MS,
  SHARED_KINDS,
  SHARED_MAX_BYTES,
  SHARED_REMOVED_AT_ONCE,
  sharedKey,
  WORK_KEPT_MS,
} from "@library/schema";
import { describe, expect, it } from "vitest";
import { SharedWorkService } from "../src/service";
import {
  allowSource,
  drop,
  figures,
  find,
  isRemoved,
  keep,
  removeSource,
  removeSources,
  runOut,
} from "../src/store";

const DAY = 24 * 3600_000;
let n = 0;
/** A key of this test's own: the files share one database. */
const fresh = () => sharedKey("test", String(++n), crypto.randomUUID());
const rows = async (key: string) =>
  (await env.DB.prepare("SELECT * FROM entries WHERE key = ?1").bind(key).first<{
    made_at: number;
    asked_at: number;
    bytes: number;
  }>()) ?? null;

describe("a hash", () => {
  it("is the same for the same parts, and tells where one part ends", async () => {
    expect(await sharedKey("a", "b")).toBe(await sharedKey("a", "b"));
    expect(await sharedKey("a", "b")).toMatch(/^[0-9a-f]{64}$/);
    expect(await sharedKey("ab", "")).not.toBe(await sharedKey("a", "b"));
  });
});

describe("work kept by a hash of its input", () => {
  it("is found again by anybody who has the same input, from any source", async () => {
    const [key, one, other] = [await fresh(), await fresh(), await fresh()];
    expect(await find(env, "gist", key, one, 1000)).toBeNull();
    expect(await keep(env, "gist", key, one, '{"summary":"Résumé"}', 1000)).toBe(true);
    expect(await find(env, "gist", key, other, 2000)).toBe('{"summary":"Résumé"}');
    expect((await rows(key))?.bytes).toBe(22);
  });

  it("is not found under another kind", async () => {
    const [key, source] = [await fresh(), await fresh()];
    await keep(env, "extract", key, source, "text", 1000);
    expect(await find(env, "gist", key, source, 1000)).toBeNull();
  });

  it("is kept once: the same input gives the same work", async () => {
    const [key, source] = [await fresh(), await fresh()];
    await keep(env, "embed", key, source, "first", 1000);
    await keep(env, "embed", key, source, "second", 2000);
    expect(await find(env, "embed", key, source, 3000)).toBe("first");
    expect((await rows(key))?.made_at).toBe(1000);
  });

  it("goes thirty days after it was last asked for, and an asking is noted once a day", async () => {
    const [key, source] = [await fresh(), await fresh()];
    const start = 10 * DAY;
    await keep(env, "transcript", key, source, "words", start);
    await find(env, "transcript", key, source, start + DAY / 2);
    expect((await rows(key))?.asked_at).toBe(start);
    await find(env, "transcript", key, source, start + 20 * DAY);
    expect((await rows(key))?.asked_at).toBe(start + 20 * DAY);

    await runOut(env, start + WORK_KEPT_MS + DAY);
    expect(await rows(key)).not.toBeNull();
    await runOut(env, start + 20 * DAY + WORK_KEPT_MS);
    expect(await rows(key)).toBeNull();
    expect(await env.WORK.get(`transcript/${key}`)).toBeNull();
    expect(
      await env.DB.prepare("SELECT 1 FROM sources WHERE key = ?1").bind(key).first(),
    ).toBeNull();
  });

  it("is not kept when it is too large, or under something that is no hash", async () => {
    const [key, source] = [await fresh(), await fresh()];
    expect(await keep(env, "extract", key, source, "x".repeat(SHARED_MAX_BYTES + 1), 1)).toBe(
      false,
    );
    expect(await keep(env, "extract", "https://example.com/a", source, "x", 1)).toBe(false);
    expect(await keep(env, "extract", key, "https://example.com/a", "x", 1)).toBe(false);
    expect(await keep(env, "page" as never, key, source, "x", 1)).toBe(false);
    expect(await find(env, "extract", key, "somebody", 1)).toBeNull();
    expect(await rows(key)).toBeNull();
  });
});

describe("a fetch", () => {
  it("is good for a day from when it was made, however often it is asked for", async () => {
    const key = await fresh();
    const start = 100 * DAY;
    await keep(env, "fetch", key, key, "<p>Monday</p>", start);
    for (let hour = 1; hour < 24; hour++)
      expect(await find(env, "fetch", key, key, start + hour * 3600_000)).toBe("<p>Monday</p>");
    expect(await find(env, "fetch", key, key, start + FETCH_GOOD_MS)).toBeNull();
  });

  it("stays as it was read while it is good, and is replaced once it is not", async () => {
    const key = await fresh();
    const start = 200 * DAY;
    await keep(env, "fetch", key, key, "<p>Monday</p>", start);
    expect(await keep(env, "fetch", key, key, "<p>Later on Monday</p>", start + 3600_000)).toBe(
      false,
    );
    expect(await find(env, "fetch", key, key, start + 2 * 3600_000)).toBe("<p>Monday</p>");
    expect(await keep(env, "fetch", key, key, "<p>Tuesday</p>", start + FETCH_GOOD_MS)).toBe(true);
    expect(await find(env, "fetch", key, key, start + FETCH_GOOD_MS + 1)).toBe("<p>Tuesday</p>");
    expect((await rows(key))?.made_at).toBe(start + FETCH_GOOD_MS);
  });

  it("is read again once it was dropped, and nothing else goes with it", async () => {
    const [key, other, text] = [await fresh(), await fresh(), await fresh()];
    await keep(env, "fetch", key, key, "<p>Access denied</p>", 1000);
    await keep(env, "fetch", other, other, "<p>Another page</p>", 1000);
    await keep(env, "extract", text, key, "Text", 1000);
    await drop(env, "fetch", key);
    expect(await find(env, "fetch", key, key, 2000)).toBeNull();
    expect(await env.WORK.get(`fetch/${key}`)).toBeNull();
    expect(await find(env, "fetch", other, other, 2000)).toBe("<p>Another page</p>");
    expect(await find(env, "extract", text, key, 2000)).toBe("Text");
    // Dropping removes no source: the page is kept again when it is read well.
    expect(await keep(env, "fetch", key, key, "<p>The page</p>", 3000)).toBe(true);
    expect(await find(env, "fetch", key, key, 3000)).toBe("<p>The page</p>");
    // What is no hash, or no kind, drops nothing.
    await drop(env, "fetch", "https://example.com/");
    await drop(env, "page" as never, key);
    expect(await find(env, "fetch", key, key, 3000)).toBe("<p>The page</p>");
  });

  it("goes a day after it was made, asked for or not", async () => {
    const key = await fresh();
    const start = 300 * DAY;
    await keep(env, "fetch", key, key, "<p>Page</p>", start);
    await find(env, "fetch", key, key, start + DAY - 1);
    await runOut(env, start + DAY - 1);
    expect(await rows(key)).not.toBeNull();
    await runOut(env, start + DAY);
    expect(await rows(key)).toBeNull();
    expect(await env.WORK.get(`fetch/${key}`)).toBeNull();
  });
});

describe("a source the admin removed", () => {
  it("takes all that was made from it, and from it alone", async () => {
    const [page, otherPage] = [await fresh(), await fresh()];
    const [text, gist, otherText] = [await fresh(), await fresh(), await fresh()];
    await keep(env, "fetch", page, page, "<p>Page</p>", 1000);
    await keep(env, "extract", text, page, "Page", 1000);
    await keep(env, "gist", gist, page, "A page.", 1000);
    await keep(env, "extract", otherText, otherPage, "Other", 1000);

    expect(await removeSource(env, page, 2000)).toBe(3);
    expect(await isRemoved(env.DB, page)).toBe(true);
    for (const [kind, key] of [
      ["fetch", page],
      ["extract", text],
      ["gist", gist],
    ] as const) {
      expect(await rows(key)).toBeNull();
      expect(await env.WORK.get(`${kind}/${key}`)).toBeNull();
    }
    expect(await find(env, "extract", otherText, otherPage, 2000)).toBe("Other");
  });

  it("takes work that a find linked to it, whoever made the work first", async () => {
    const [mirror, original, text] = [await fresh(), await fresh(), await fresh()];
    await keep(env, "extract", text, original, "The same words", 1000);
    expect(await find(env, "extract", text, mirror, 1500)).toBe("The same words");
    await removeSource(env, mirror, 2000);
    expect(await find(env, "extract", text, original, 2500)).toBeNull();
  });

  it("goes with many others in one call, and what is no hash is passed over", async () => {
    const [one, two, other, both] = [await fresh(), await fresh(), await fresh(), await fresh()];
    await keep(env, "fetch", one, one, "<p>One</p>", 1000);
    await keep(env, "extract", both, one, "Both", 1000);
    await keep(env, "extract", both, two, "Both", 1000);
    await keep(env, "fetch", other, other, "<p>Other</p>", 1000);
    // More than one statement could name with a parameter for each.
    const never = await Promise.all(Array.from({ length: 300 }, () => fresh()));
    expect(await removeSources(env, [one, two, ...never, "https://example.com/"], 2000)).toBe(2);
    for (const source of [one, two, ...never.slice(-1)])
      expect(await isRemoved(env.DB, source)).toBe(true);
    expect(await isRemoved(env.DB, "https://example.com/")).toBe(false);
    expect(await find(env, "fetch", other, other, 2500)).toBe("<p>Other</p>");
    await expect(
      removeSources(env, Array(SHARED_REMOVED_AT_ONCE + 1).fill(one), 2000),
    ).rejects.toThrow("too many");
  });

  it("is given nothing and keeps nothing from then on, until it is let in again", async () => {
    const [page, text] = [await fresh(), await fresh()];
    await removeSource(env, page, 1000);
    expect(await keep(env, "fetch", page, page, "<p>Page</p>", 2000)).toBe(false);
    expect(await keep(env, "extract", text, page, "Page", 2000)).toBe(false);
    expect(await rows(page)).toBeNull();
    expect(await env.WORK.get(`fetch/${page}`)).toBeNull();

    // The same words reached from another address are that address's.
    const elsewhere = await fresh();
    await keep(env, "extract", text, elsewhere, "Page", 2000);
    expect(await find(env, "extract", text, page, 2500)).toBeNull();
    expect(await find(env, "extract", text, elsewhere, 2500)).toBe("Page");

    await allowSource(env.DB, page);
    expect(await keep(env, "fetch", page, page, "<p>Page</p>", 3000)).toBe(true);
    expect(await find(env, "fetch", page, page, 3500)).toBe("<p>Page</p>");
  });
});

describe("a source removed while its work is being kept", () => {
  /** A bucket in which the admin's removal lands at a chosen moment of a write. */
  const removingAt = (when: "before" | "after", source: string) =>
    ({
      DB: env.DB,
      WORK: new Proxy(env.WORK, {
        get(bucket, name) {
          if (name !== "put") {
            const value = Reflect.get(bucket, name);
            return typeof value === "function" ? value.bind(bucket) : value;
          }
          return async (...args: Parameters<R2Bucket["put"]>) => {
            if (when === "before") await removeSource(env, source, 1500);
            const put = await bucket.put(...args);
            if (when === "after") await removeSource(env, source, 1500);
            return put;
          };
        },
      }),
    }) as Pick<Env, "DB" | "WORK">;

  it.each(["before", "after"] as const)(
    "leaves nothing in the bucket when the removal comes %s the work is written",
    async (when) => {
      const [page, text] = [await fresh(), await fresh()];
      expect(await keep(removingAt(when, page), "extract", text, page, "Page", 1000)).toBe(false);
      expect(await env.WORK.get(`extract/${text}`)).toBeNull();
      expect(await rows(text)).toBeNull();
      expect(
        await env.DB.prepare("SELECT 1 FROM sources WHERE key = ?1").bind(text).first(),
      ).toBeNull();
    },
  );

  it("writes work again whose writing failed before", async () => {
    const [page, text] = [await fresh(), await fresh()];
    await keep(env, "extract", text, page, "Page", 1000);
    await env.WORK.delete(`extract/${text}`);
    expect(await find(env, "extract", text, page, 1500)).toBeNull();
    expect(await keep(env, "extract", text, page, "Page", 2000)).toBe(true);
    expect(await find(env, "extract", text, page, 2500)).toBe("Page");
  });
});

describe("the figures", () => {
  it("name every kind, with nothing of what is kept", async () => {
    const before = await figures(env.DB);
    expect(before.map(({ kind }) => kind)).toEqual([...SHARED_KINDS]);
    const key = await fresh();
    await keep(env, "describe", key, await fresh(), "A chart.", 1000);
    const after = await figures(env.DB);
    const of = (list: typeof after) => list.find(({ kind }) => kind === "describe");
    expect(of(after)?.entries).toBe((of(before)?.entries ?? 0) + 1);
    expect(of(after)?.bytes).toBe((of(before)?.bytes ?? 0) + 8);
  });
});

describe("the contract", () => {
  it("is what the entrypoint offers", () => {
    const offered = Object.getOwnPropertyNames(SharedWorkService.prototype)
      .filter((name) => name !== "constructor")
      .sort();
    expect(offered).toEqual([
      "allow",
      "drop",
      "figures",
      "find",
      "keep",
      "remove",
      "removeAll",
      "removed",
    ]);
  });
});
