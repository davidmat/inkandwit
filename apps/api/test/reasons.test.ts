import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ITEM_COLUMNS, type ItemRow, rowItem, toItem } from "../src/library";
import { MAX_ATTEMPTS } from "../src/pipeline";
import { OUR_FAULT, plainOrNone, plainReason } from "../src/reasons";
import { call, createUser, drainQueue, noFetch } from "./helpers";
import { clearQueue } from "./intelligence";

// What is failed here on purpose is this file's alone: a save another file left in the shared queue
// would fail with it, and be counted with it.
beforeEach(() => clearQueue());

/** The stages the keeper is told of. */
const faults = (lines: unknown[][]) =>
  lines
    .flat()
    .map((line) => line as { "event.name"?: string; stage?: string })
    .filter((line) => line?.["event.name"] === "stage.failed")
    .map((line) => line.stage);

describe("why a stage failed, as a member is told", () => {
  it("keeps a reason written for the member", () => {
    for (const reason of [
      "the page answered 404",
      "its captions could not be read",
      "it did not finish in 3 attempts",
      "This post is not on X any more.",
      // Words a system also uses, in a sentence that is none of its marks.
      "the page is a list of SQL exercises with no text of its own",
      "the network connection was lost while the file came",
      "the feed gave a title of null and nothing else",
      "an internal error page was all the site answered with",
      // A network that failed is the page's or the site's, and says so.
      "fetch failed",
      "Network connection lost.",
      "the page said: D1_ERROR",
    ])
      expect(plainReason(reason)).toBe(reason);
  });

  it("says one sentence where the words are a system's", () => {
    for (const words of [
      "D1_ERROR: x_capture_posts is not in a member's store (decision 1004)",
      "D1_ERROR: no such table: items: SQLITE_ERROR",
      'D1_EXEC_ERROR: Error in line 1: near "x": syntax error',
    ])
      expect(plainReason(words)).toBe(OUR_FAULT);
    expect(plainOrNone(null)).toBeNull();
  });

  const save = async (cookie: string, url: string) =>
    (
      (await (
        await call("/items", { method: "POST", cookie, body: JSON.stringify({ url }) })
      ).json()) as {
        id: string;
      }
    ).id;
  const answered = async (cookie: string, id: string) =>
    (await (await call(`/items/${id}`, { cookie })).json()) as { status: string; error: string };

  it("keeps a stage's fault as the sentence, and logs the error's own words", async () => {
    const ada = await createUser();
    const id = await save(ada.cookie, `https://example.com/fault-${crypto.randomUUID()}`);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await drainQueue(
        {
          ...noFetch,
          fetchPage: async () => {
            throw new Error("D1_ERROR: no such table: nowhere: SQLITE_ERROR");
          },
        },
        MAX_ATTEMPTS,
      );
      expect(logged.mock.calls.flat().join(" ")).toContain("no such table: nowhere");
      // And the keeper hears of it (decision 1272).
      expect(faults(logged.mock.calls)).toEqual(["snapshot"]);
    } finally {
      logged.mockRestore();
    }
    const kept = await env.DB.prepare("SELECT status, error FROM items WHERE id = ?")
      .bind(id)
      .first<{ status: string; error: string }>();
    expect(kept).toEqual({ status: "failed", error: OUR_FAULT });
    expect(await answered(ada.cookie, id)).toMatchObject({ status: "failed", error: OUR_FAULT });
  });

  it("tells the keeper of a mistake in the program, and never of a page's own failure", async () => {
    const ada = await createUser();
    const failing = async (error: unknown) => {
      await save(ada.cookie, `https://example.com/told-${crypto.randomUUID()}`);
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const fetchPage = async () => {
          throw error;
        };
        await drainQueue({ ...noFetch, fetchPage }, MAX_ATTEMPTS);
        return faults(logged.mock.calls);
      } finally {
        logged.mockRestore();
      }
    };
    expect(
      await failing(new TypeError("Cannot read properties of undefined (reading 'x')")),
    ).toEqual(["snapshot"]);
    expect(await failing(new Error("the page answered 404"))).toEqual([]);
    expect(await failing(new TypeError("Invalid URL"))).toEqual([]);
    expect(await failing(new Error("Network connection lost."))).toEqual([]);
  });

  it("counts an error of the web app by its names, and takes no words for it", async () => {
    const ada = await createUser();
    const seen = { kind: "TypeError", place: "/items/$itemId", frame: "index-Ab_1.js:1:7" };
    const say = (body: unknown) =>
      call("/client-errors", { method: "POST", cookie: ada.cookie, body: JSON.stringify(body) });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await say(seen)).status).toBe(204);
      for (const part of [{ kind: "My diary" }, { place: "/items/My diary" }, { frame: "x y" }])
        expect((await say({ ...seen, ...part })).status).toBe(400);
      expect(logged.mock.calls).toEqual([
        [
          {
            message: "The web app: TypeError at /items/$itemId",
            "event.name": "web.error",
            ...seen,
          },
        ],
      ]);
    } finally {
      logged.mockRestore();
    }
  });

  it("logs the words of a try that is made again, which no row holds", async () => {
    const ada = await createUser();
    const id = await save(ada.cookie, `https://example.com/again-${crypto.randomUUID()}`);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await drainQueue({
        ...noFetch,
        fetchPage: async () => {
          throw new Error("D1_ERROR: no such table: elsewhere: SQLITE_ERROR");
        },
      });
      const lines = logged.mock.calls.flat().filter((line) => /elsewhere/.test(String(line)));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("to try again");
    } finally {
      logged.mockRestore();
    }
    const job = await env.DB.prepare(
      "SELECT status, error FROM jobs WHERE item_id = ? AND error IS NOT NULL",
    )
      .bind(id)
      .first<{ status: string; error: string }>();
    expect(job).toEqual({ status: "queued", error: OUR_FAULT });
  });

  it("answers the sentence for a row that still holds an error's words, and keeps a reason for the member", async () => {
    const ada = await createUser();
    const id = await save(ada.cookie, `https://example.com/kept-${crypto.randomUUID()}`);
    await drainQueue(
      {
        ...noFetch,
        fetchPage: async () => {
          throw new Error("the page answered 404");
        },
      },
      MAX_ATTEMPTS,
    );
    expect(await answered(ada.cookie, id)).toMatchObject({
      status: "failed",
      error: "the page answered 404",
    });
    await env.DB.prepare("UPDATE items SET error = ? WHERE id = ?")
      .bind("D1_ERROR: x_capture_posts is not in a member's store (decision 1004)", id)
      .run();
    expect(await answered(ada.cookie, id)).toMatchObject({ status: "failed", error: OUR_FAULT });
    const list = (await (await call("/items", { cookie: ada.cookie })).json()) as {
      items: { id: string; error: string | null }[];
    };
    expect(list.items.find((item) => item.id === id)?.error).toBe(OUR_FAULT);
    const sync = (await (await call("/sync", { cookie: ada.cookie })).json()) as {
      items: { id: string; error: string | null }[];
    };
    expect(sync.items.find((item) => item.id === id)?.error).toBe(OUR_FAULT);
    // What a change's record and an undo keep is the row's.
    const row = await env.DB.prepare(`SELECT ${ITEM_COLUMNS} FROM items WHERE id = ?`)
      .bind(id)
      .first<ItemRow>();
    expect(rowItem(row as ItemRow).error).toContain("D1_ERROR");
    expect(toItem(row as ItemRow).error).toBe(OUR_FAULT);
  });
});
