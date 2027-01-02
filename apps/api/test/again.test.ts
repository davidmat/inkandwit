/**
 * Milestone 21, criteria 7 and 8 (decisions 1081 and 1082): what failed while a service was away
 * is tried again for a day, and a message the queue gave up on is kept, sent again, and shown.
 */
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src";
import { deadLetters, dropDeadLetters, resendDeadLetters, tryAgain } from "../src/again";
import { MAX_ATTEMPTS, messageOf, type PipelineMessage } from "../src/pipeline";
import { newId } from "../src/util";
import { call, createUser, drainQueue, noFetch, queued, testEnv } from "./helpers";
import { article } from "./intelligence";

const HOUR = 3600_000;

/** Later than anything the step waits for by itself at this point, by the hours given. */
const inHours = (hours: number) => Date.now() + hours * HOUR + 60_000;

// Stages other files left failed are in the same database: the step is to find this file's only.
beforeEach(async () => {
  queued.length = 0;
  await env.DB.batch([
    env.DB.prepare("UPDATE jobs SET again_at = NULL"),
    env.DB.prepare("UPDATE dead_letters SET again_at = NULL"),
  ]);
});

const down = {
  ...noFetch,
  fetchPage: async (): Promise<string> => {
    throw new Error("the page did not answer: 503");
  },
};
const up = {
  ...noFetch,
  fetchPage: async () =>
    article("Back again", [
      "Half of all links cited in court opinions stop working within a decade, a study found.",
      "Archiving a snapshot of every saved page keeps the original text available to its reader.",
    ]),
};

async function save(cookie: string): Promise<string> {
  const answer = await call("/items", {
    method: "POST",
    cookie,
    body: JSON.stringify({ url: `https://away.example/${newId()}` }),
  });
  expect(answer.status).toBe(202);
  return ((await answer.json()) as { id: string }).id;
}
const status = async (id: string) =>
  (
    await env.DB.prepare("SELECT status FROM items WHERE id = ?")
      .bind(id)
      .first<{ status: string }>()
  )?.status;
const job = (id: string, stage = "snapshot") =>
  env.DB.prepare("SELECT status, again, again_at FROM jobs WHERE item_id = ? AND stage = ?")
    .bind(id, stage)
    .first<{ status: string; again: number; again_at: number | null }>();

describe("a stage that failed while something was away", () => {
  it("is tried again after one, six and twenty-four hours, and heals the item by itself", async () => {
    const { cookie } = await createUser();
    const id = await save(cookie);
    await drainQueue(down, MAX_ATTEMPTS);
    expect(await status(id)).toBe("failed");
    expect(await job(id)).toMatchObject({ status: "failed", again: 1 });

    // Not before its time.
    await tryAgain(testEnv, Date.now() + HOUR / 2);
    expect(queued).toEqual([]);

    await tryAgain(testEnv, inHours(1));
    expect(queued).toMatchObject([{ stage: "snapshot", itemId: id, again: 1 }]);
    // Run twice, the step sends it once.
    await tryAgain(testEnv, inHours(1));
    expect(queued).toHaveLength(1);
    expect(await status(id)).toBe("queued");
    // Still away. Tried again it is given fewer tries, since the next time is hours away.
    await drainQueue(down, 2);
    const second = await job(id);
    expect(second).toMatchObject({ status: "failed", again: 2 });
    expect(((second?.again_at ?? 0) - Date.now()) / HOUR).toBeCloseTo(5, 1);

    await tryAgain(testEnv, inHours(5));
    await drainQueue(up);
    expect(await status(id)).toBe("ready");
    expect(await job(id)).toMatchObject({ status: "done", again_at: null });
    expect(await job(id, "enrich")).toMatchObject({ status: "done" });
  });

  it("is given up on after the third time, and its member's Retry starts from the beginning", async () => {
    const { cookie } = await createUser();
    const id = await save(cookie);
    await drainQueue(down, MAX_ATTEMPTS);
    for (const hours of [1, 5, 18]) {
      await tryAgain(testEnv, inHours(hours));
      expect(queued).toHaveLength(1);
      await drainQueue(down, 2);
    }
    expect(await job(id)).toEqual({ status: "failed", again: 4, again_at: null });
    await tryAgain(testEnv, inHours(1000));
    expect(queued).toEqual([]);

    // Retry saves the same address again.
    const { url } = (await env.DB.prepare("SELECT url FROM items WHERE id = ?")
      .bind(id)
      .first<{ url: string }>()) as { url: string };
    const retry = await call("/items", { method: "POST", cookie, body: JSON.stringify({ url }) });
    expect(retry.ok).toBe(true);
    expect(await job(id)).toMatchObject({ status: "queued", again: 0, again_at: null });
    await drainQueue(up);
    expect(await status(id)).toBe("ready");
  });

  it("is sent as the message it was: a figure of a body, or the item's own visual pass", () => {
    expect(messageOf("u", "i", "visual", "p")).toMatchObject({ stage: "picture", picture: "p" });
    expect(messageOf("u", "i", "visual", "")).toMatchObject({ stage: "visual" });
    expect(messageOf("u", "i", "transcribe", "s")).toMatchObject({ stage: "media", src: "s" });
  });

  it("waits while its item is in Deleted or its account is paused", async () => {
    const alice = await createUser();
    const deleted = await save(alice.cookie);
    const bob = await createUser();
    const paused = await save(bob.cookie);
    await drainQueue(down, MAX_ATTEMPTS);
    await env.DB.prepare("UPDATE items SET deleted_at = 1 WHERE id = ?").bind(deleted).run();
    await env.DB.prepare("UPDATE users SET paused_at = 1 WHERE id = ?").bind(bob.id).run();
    await tryAgain(testEnv, inHours(1));
    expect(queued).toEqual([]);
    expect(await job(paused)).toMatchObject({ status: "failed", again: 1 });
  });
});

/** Hands messages to the Worker as the dead-letter queue does. */
async function arrive(
  bodies: object[],
  environment: Env = testEnv,
  ids = bodies.map(() => newId()),
) {
  const outcomes: string[] = [];
  await worker.queue(
    {
      queue: "library-local-dead",
      messages: bodies.map((body, i) => ({
        id: ids[i],
        timestamp: new Date(),
        attempts: 1,
        body,
        ack: () => outcomes.push("ack"),
        retry: () => outcomes.push("retry"),
      })),
    } as unknown as MessageBatch<PipelineMessage>,
    environment,
  );
  return outcomes;
}
const kept = async (userId: string) =>
  (
    await env.DB.prepare("SELECT kind, message, again_at FROM dead_letters WHERE user_id = ?")
      .bind(userId)
      .all<{ kind: string; message: string; again_at: number | null }>()
  ).results;

describe("a message the queue gave up on", () => {
  it("is handed to the dead-letter queue, not dropped, when its last try fails", async () => {
    const { id: userId } = await createUser();
    const broken = {
      ...testEnv,
      DB: {
        prepare: () => {
          throw new Error("D1 is away");
        },
      },
    } as unknown as Env;
    const outcomes: string[] = [];
    const { handleBatch } = await import("../src/pipeline");
    await handleBatch(
      {
        messages: [
          {
            id: newId(),
            attempts: MAX_ATTEMPTS,
            body: { stage: "index", userId, noteId: "n" },
            ack: () => outcomes.push("ack"),
            retry: () => outcomes.push("retry"),
          },
        ],
      } as unknown as MessageBatch<PipelineMessage>,
      broken,
      noFetch,
    );
    expect(outcomes).toEqual(["retry"]);
  });

  it("is kept when the queue does not take it, for each change of a note (#824)", async () => {
    const { id: userId, cookie } = await createUser();
    const item = await save(cookie);
    queued.length = 0;
    const refusing = {
      ...testEnv,
      INGEST: { send: () => Promise.reject(new Error("the queue is away")) } as unknown as Queue,
    };
    const kept = async () =>
      (
        await env.DB.prepare(
          "SELECT message, again_at FROM dead_letters WHERE user_id = ? ORDER BY created_at",
        )
          .bind(userId)
          .all<{ message: string; again_at: number | null }>()
      ).results;
    const made = await call(
      "/notes",
      {
        method: "POST",
        cookie,
        body: JSON.stringify({
          targetType: "item",
          targetId: item,
          body: "A thought to find again.",
        }),
      },
      refusing,
    );
    expect(made.status).toBe(201);
    const { id: noteId } = (await made.json()) as { id: string };
    expect(await kept()).toHaveLength(1);
    const path = `/notes/${noteId}`;
    const body = JSON.stringify({ body: "Another thought." });
    expect((await call(path, { method: "PATCH", cookie, body }, refusing)).ok).toBe(true);
    expect(await kept()).toHaveLength(2);
    expect((await call(path, { method: "DELETE", cookie }, refusing)).ok).toBe(true);
    const all = await kept();
    expect(all.map((row) => JSON.parse(row.message))).toEqual(
      Array(3).fill({ stage: "index", userId, noteId }),
    );
    expect(all.every((row) => row.again_at !== null)).toBe(true);

    await tryAgain(testEnv, inHours(1));
    expect(queued).toEqual(Array(3).fill({ stage: "index", userId, noteId, again: 1 }));
    expect(await kept()).toEqual([]);
    queued.length = 0;
  });

  it("has two tries when it is sent again, and is then kept for the next time", async () => {
    const { id: userId } = await createUser();
    const { handleBatch } = await import("../src/pipeline");
    const broken = {
      ...noFetch,
      fetchSource: () => Promise.reject(new Error("away")),
      runner: () => {
        throw new Error("the model is away");
      },
    };
    const outcomes: string[] = [];
    for (const attempts of [1, 2])
      await handleBatch(
        {
          messages: [
            {
              id: newId(),
              attempts,
              body: { stage: "index", userId, noteId: "n", again: 1 },
              ack: () => outcomes.push("ack"),
              retry: () => outcomes.push("retry"),
            },
          ],
        } as unknown as MessageBatch<PipelineMessage>,
        testEnv,
        broken,
      );
    expect(outcomes).toEqual(["retry", "ack"]);
    expect(await kept(userId)).toMatchObject([
      {
        kind: "index",
        again_at: expect.any(Number),
        message: expect.stringContaining('"again":1'),
      },
    ]);
  });

  it("is kept once, sent again over a day, and then waits for the admin", async () => {
    const { id: userId } = await createUser();
    const message = { stage: "index", userId, noteId: newId() };
    const id = newId();
    expect(await arrive([message], testEnv, [id])).toEqual(["ack"]);
    await arrive([message], testEnv, [id]);
    expect(await kept(userId)).toHaveLength(1);

    for (const [again, hours] of [1, 5, 18].entries()) {
      await tryAgain(testEnv, inHours(hours));
      expect(queued).toEqual([{ ...message, again: again + 1 }]);
      expect(await kept(userId)).toEqual([]);
      await arrive(queued.splice(0));
    }
    expect(await kept(userId)).toMatchObject([{ kind: "index", again_at: null }]);
    await tryAgain(testEnv, inHours(1000));
    expect(queued).toEqual([]);
  });

  it("stays in the queue while the database is away, and is not kept for an account that is gone", async () => {
    const { id: userId } = await createUser();
    const away = {
      ...testEnv,
      DB: {
        prepare: () => {
          throw new Error("D1 is away");
        },
      },
    } as unknown as Env;
    const message = { stage: "index", userId, noteId: "n" };
    expect(await arrive([message], away)).toEqual(["retry"]);
    const gone = newId();
    expect(await arrive([{ ...message, userId: gone }])).toEqual(["ack"]);
    expect(await kept(gone)).toEqual([]);
  });

  it("is counted by kind for the admin, who sends it again or deletes it", async () => {
    const { id: userId } = await createUser();
    const actor = { id: userId, name: "Admin", via: "portal" as const };
    const message = { stage: "ground", userId, pitchId: newId(), check: 1 };
    // Its tries are over: `again` says it was sent three times.
    await arrive([
      { ...message, again: 3 },
      { ...message, again: 3 },
    ]);
    const ground = async () => (await deadLetters(env.DB)).find((l) => l.kind === "ground");
    expect(await ground()).toMatchObject({ count: 2, stuck: 2 });
    expect(await resendDeadLetters(testEnv, actor, "ground")).toEqual({ count: 2 });
    // As if for the first time, so a day of tries is before it again.
    expect(queued.splice(0)).toEqual([message, message]);
    expect(await ground()).toBeUndefined();
    expect(await resendDeadLetters(testEnv, actor, "ground")).toMatchObject({ status: 404 });

    await arrive([message]);
    // Not while its member is paused: the queue would drop it unread.
    const pause = (at: number | null) =>
      env.DB.prepare("UPDATE users SET paused_at = ? WHERE id = ?").bind(at, userId).run();
    await pause(1);
    expect(await resendDeadLetters(testEnv, actor, "ground")).toEqual({ count: 0 });
    expect(queued).toEqual([]);
    expect(await ground()).toMatchObject({ count: 1 });
    await pause(null);
    // Deleting takes what waits for the admin, never what is still tried by itself.
    expect(await dropDeadLetters(env.DB, actor, "ground")).toMatchObject({ status: 404 });
    await arrive([{ ...message, again: 3 }]);
    expect(await dropDeadLetters(env.DB, actor, "ground")).toEqual({ count: 1 });
    expect(await ground()).toMatchObject({ count: 1, stuck: 0 });
    expect(await dropDeadLetters(env.DB, actor, "ground")).toMatchObject({ status: 404 });
    const { results } = await env.DB.prepare(
      "SELECT action, subject, before FROM admin_audit WHERE admin_id = ? ORDER BY seq",
    )
      .bind(userId)
      .all();
    expect(results).toEqual([
      { action: "letters.resend", subject: "ground", before: '{"kept":2}' },
      { action: "letters.resend", subject: "ground", before: '{"kept":1}' },
      { action: "letters.drop", subject: "ground", before: '{"kept":1}' },
    ]);
  });
});
