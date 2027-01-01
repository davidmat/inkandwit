/**
 * How an item is filed (decisions 1840 and 1845): what a hand set holds, tags of one meaning are
 * one tag, and Topics are specific, described and made once.
 */
import { env } from "cloudflare:test";
import { type Block, ItemEnrichment } from "@library/schema";
import { beforeEach, describe, expect, it } from "vitest";
import { modelsFor } from "../src/ai";
import { enrichItem, pickTopicCandidates } from "../src/enrichment";
import { LibrarianActions } from "../src/librarian";
import { Library } from "../src/library";
import { newId } from "../src/util";
import { call, createUser, drainQueue, resetModels, testEnv } from "./helpers";
import { article, clearQueue, saveAndProcess } from "./intelligence";
import type { FakeGateway } from "./models";

const TEXT = [
  "Saving a page should take one click and ask nothing, because any question at save time means fewer saves.",
  "A snapshot of the page as the reader saw it protects against link rot and lets extraction run again later.",
];
const PAGE = article("Keeping what you read", TEXT);

let gateway: FakeGateway;
beforeEach(() => {
  gateway = resetModels();
  clearQueue();
});

const filed = async (cookie: string, id: string) => {
  const found = ItemEnrichment.parse(
    await (await call(`/items/${id}/enrichment`, { cookie })).json(),
  );
  return { tags: found.tags.map((t) => t.name), topics: found.topics.map((t) => t.name) };
};

const librarian = (userId: string) => new LibrarianActions(env.DB, userId);
const assistant = (userId: string) =>
  new LibrarianActions(env.DB, userId, null, { role: "assistant", origin: null });

/** A library's tags and Topics as rows, without an item. */
async function makeTopic(userId: string, name: string, description = "") {
  const id = newId();
  await env.DB.prepare(
    "INSERT INTO topics (id, user_id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)",
  )
    .bind(id, userId, name, description)
    .run();
  return id;
}

describe("what a hand chose for an item (decision 1840)", () => {
  it("keeps the tag an assistant set before the item was enriched", async () => {
    const { id: userId, cookie } = await createUser();
    const response = await call("/items", {
      method: "POST",
      cookie,
      body: JSON.stringify({ url: "https://example.com/first", html: PAGE }),
    });
    const { id } = (await response.json()) as { id: string };
    await assistant(userId).setGroups("tag", id, ["To Cite"], [], "The member asked.");
    await drainQueue();
    expect((await filed(cookie, id)).tags).toEqual([
      "saving",
      "snapshots",
      "to-cite",
      "web-archiving",
    ]);
  });

  it("keeps what the Librarian added and took off when the item is enriched again", async () => {
    const { id: userId, cookie } = await createUser();
    const src = "https://media.example.org/talk.mp3";
    const html = PAGE.replace("</article>", `<audio src="${src}" controls></audio></article>`);
    const id = await saveAndProcess(cookie, "https://example.com/talk", html, {
      fetchFile: async () => new Response("gone", { status: 404 }),
    } as never);
    const actions = librarian(userId);
    await actions.setGroups("tag", id, ["queues"], ["Snapshots"], "It is about queues.");
    await actions.setGroups(
      "topic",
      id,
      ["Work Queues"],
      ["Personal Knowledge Management"],
      "It fits there.",
    );
    const before = await filed(cookie, id);
    expect(before.tags).toEqual(["queues", "saving", "web-archiving"]);
    expect(before.topics).toEqual(["Work Queues"]);

    const said: Block[] = [
      {
        type: "paragraph",
        content: [{ text: "A queue holds the work until a worker has time for it." }],
        time: { start: 0, end: 5 },
      },
    ];
    await new Library(env.DB, userId).recordTranscript(id, src, said);
    await enrichItem(
      env.DB,
      testEnv.VECTORS,
      new Library(env.DB, userId),
      await modelsFor(testEnv, userId),
      id,
    );
    // The model proposed the same tags and Topic as the first time.
    expect(await filed(cookie, id)).toEqual(before);

    // What enrichment set itself it still takes off.
    gateway.renditions = { ...gateway.renditions, tags: ["printing"] };
    await call(`/items/${id}/enrich`, { method: "POST", cookie });
    await drainQueue();
    expect((await filed(cookie, id)).tags).toEqual(["printing", "queues"]);
  });

  it("holds to the owner's Undo of what the Librarian added or took off", async () => {
    const { id: userId, cookie } = await createUser();
    const id = await saveAndProcess(cookie, "https://example.com/undone", PAGE);
    const before = await filed(cookie, id);
    const undone = async (add: string[], remove: string[]) => {
      const done = await librarian(userId).setGroups("tag", id, add, remove, "It fits.");
      if (!("activityId" in done)) throw new Error(JSON.stringify(done));
      const res = await call(`/activity/${done.activityId}/undo`, { method: "POST", cookie });
      expect(res.status).toBe(200);
    };
    await undone(["printing"], []);
    await undone([], ["snapshots"]);
    expect(await filed(cookie, id)).toEqual(before);

    // The model now wants the tag the owner sent away, and not the one they kept.
    gateway.renditions = { ...gateway.renditions, tags: ["printing", "saving"] };
    await call(`/items/${id}/enrich`, { method: "POST", cookie });
    await drainQueue();
    expect((await filed(cookie, id)).tags).toEqual(["saving", "snapshots"]);
  });

  it("finds a tag however it is written, and keeps a new one in one form", async () => {
    const { id: userId, cookie } = await createUser();
    const id = await saveAndProcess(cookie, "https://example.com/ml", PAGE);
    await env.DB.prepare(
      "INSERT INTO tags (id, user_id, name, created_at, updated_at) VALUES (?, ?, 'machine learning', 1, 1)",
    )
      .bind(newId(), userId)
      .run();
    await librarian(userId).setGroups(
      "tag",
      id,
      ["Machine Learning", "machine-learning", "Neural Networks"],
      [],
      "It is about these.",
    );
    const { tags } = await filed(cookie, id);
    expect(tags).toContain("machine learning");
    expect(tags).not.toContain("machine-learning");
    expect(tags).not.toContain("Machine Learning");
    expect(tags).toContain("neural-networks");
    const removed = await librarian(userId).setGroups("tag", id, [], ["Machine-Learning"], "No.");
    expect(removed).toMatchObject({ ok: true });
    expect((await filed(cookie, id)).tags).not.toContain("machine learning");
  });
});

describe("tags (decision 1845)", () => {
  it("gives a second item on a subject the first one's tag", async () => {
    const { cookie } = await createUser();
    gateway.renditions = { ...gateway.renditions, tags: ["stencil-duplicator"] };
    await saveAndProcess(cookie, "https://example.com/one", PAGE);
    gateway.renditions = { ...gateway.renditions, tags: ["Stencil Duplicating"] };
    const second = await saveAndProcess(cookie, "https://example.com/two", PAGE);
    expect((await filed(cookie, second)).tags).toEqual(["stencil-duplicator"]);
  });
});

describe("Topics (decision 1845)", () => {
  it("are made with a description, which the question for the next item carries", async () => {
    const { cookie } = await createUser();
    gateway.renditions = {
      ...gateway.renditions,
      topics: [{ name: "Web Archiving", description: "Keeping pages before they vanish" }],
    };
    await saveAndProcess(cookie, "https://example.com/one", PAGE);
    const { topics } = (await (await call("/topics", { cookie })).json()) as {
      topics: { name: string; description: string }[];
    };
    expect(topics).toEqual([
      expect.objectContaining({
        name: "Web Archiving",
        description: "Keeping pages before they vanish",
      }),
    ]);
    gateway.calls.length = 0;
    await saveAndProcess(cookie, "https://example.com/two", PAGE);
    expect(JSON.stringify(gateway.callsFor("decide")[0]?.body.questions)).toContain(
      "(Keeping pages before they vanish)",
    );
  });

  it("makes a narrower Topic for a cluster inside one that holds most of the library", async () => {
    const { id: userId, cookie } = await createUser();
    const wide = await makeTopic(userId, "Technology");
    const item = (i: number, title: string) =>
      env.DB.prepare(
        "INSERT INTO items (id, user_id, url, type, title, shelf, status, enrichment, created_at, updated_at) VALUES (?, ?, ?, 'article', ?, 'reading', 'ready', 'done', 1, 1)",
      ).bind(`${userId}-${i}`, userId, `https://example.com/wide/${i}`, title);
    const inWide = (i: number) =>
      env.DB.prepare(
        "INSERT INTO item_topics (id, user_id, item_id, topic_id, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)",
      ).bind(newId(), userId, `${userId}-${i}`, wide);
    await env.DB.batch(
      Array.from({ length: 14 }, (_, i) => [item(i, `Thing ${i}`), inWide(i)]).flat(),
    );
    const only = { ...gateway.renditions, topics: ["Stencil Printing"] };
    gateway.renditions = only;
    // Nothing of the library is near this item yet: the wide Topic is all it gets.
    const alone = await saveAndProcess(cookie, "https://example.com/alone", PAGE);
    expect((await filed(cookie, alone)).topics).toEqual(["Technology"]);

    // A second and a third on the same subject have neighbours in the wide Topic.
    await saveAndProcess(cookie, "https://example.com/near", PAGE);
    const third = await saveAndProcess(cookie, "https://example.com/third", PAGE);
    expect((await filed(cookie, third)).topics).toEqual(["Stencil Printing", "Technology"]);
  });

  it("does not make a Topic the library has under another name", async () => {
    const { id: userId, cookie } = await createUser();
    await makeTopic(userId, "Mimeography", "Printing through a stencil");
    gateway.renditions = { ...gateway.renditions, topics: ["Stencil Printing"] };
    // The item is not said to belong there at first, as a cascade may judge.
    gateway.answers.topic_ = { noul: 0.02 };
    gateway.answers.same = { choice: "topic_0", confidence: 0.95, probabilities: {} };
    const id = await saveAndProcess(cookie, "https://example.com/same", PAGE);
    expect((await filed(cookie, id)).topics).toEqual(["Mimeography"]);
  });

  it("ends thirty links saved at once with no two Topics that mean the same", async () => {
    const { id: userId } = await createUser();
    const library = new Library(env.DB, userId);
    const SUBJECTS = ["Ponds", "Kites", "Clocks", "Maps", "Breads"];
    const WAYS = [
      (s: string) => `${s} History`,
      (s: string) => `All About ${s}`,
      (s: string) => `${s} Studies`,
    ];
    const subjectIn = (text: string) => SUBJECTS.find((s) => text.includes(s));
    const ids: string[] = [];
    for (let i = 0; i < 30; i++) {
      const id = newId();
      const title = `${SUBJECTS[i % 5]} ${i}`;
      await env.DB.prepare(
        "INSERT INTO items (id, user_id, url, type, title, shelf, status, enrichment, created_at, updated_at) VALUES (?, ?, ?, 'article', ?, 'reading', 'ready', 'pending', 1, 1)",
      )
        .bind(id, userId, `https://example.com/burst/${i}`, title)
        .run();
      await library.recordContent(id, {
        blocks: TEXT.map((text) => ({ type: "paragraph", content: [{ text }] })),
        extractor: { name: "defuddle", version: "1" },
        quality: 1,
        trace: [],
        title,
        author: null,
        language: "en",
      });
      ids.push(id);
    }
    const runner = gateway.runner;
    gateway.runner = async (model, body, workload, ...rest) => {
      const asked = JSON.stringify(body);
      const b = body as { questions?: Record<string, { criteria?: Record<string, string> }> };
      if (workload === "summarise" && !asked.includes("Key points:")) {
        const at = Number(/burst\/(\d+)/.exec(asked)?.[1]);
        const name = WAYS[at % 3]?.(SUBJECTS[at % 5] as string);
        gateway.renditions = { ...gateway.renditions, topics: [name] };
      }
      if (workload !== "decide" || !b.questions) return runner(model, body, workload, ...rest);
      const state = JSON.stringify({ ...b, questions: undefined });
      const answers: Record<string, unknown> = {};
      for (const [name, question] of Object.entries(b.questions)) {
        if (name === "same") {
          const subject = subjectIn(state) as string;
          const found = Object.entries(question.criteria ?? {}).find(
            ([key, words]) => key !== "none" && words.includes(subject),
          );
          answers[name] = { choice: found?.[0] ?? "none", confidence: 0.95 };
        } else if (name.startsWith("topic_")) answers[name] = { noul: 0.02 };
        else if (name === "triage") answers[name] = { score: 2, confidence: 0.9 };
        else if (name === "type") answers[name] = { choice: "article", confidence: 0.95 };
        else answers[name] = { noul: 0.95 };
      }
      return { answers, usage: { total_input_tokens: 1, total_output_tokens: 0 } };
    };
    const models = await modelsFor(testEnv, userId);
    await Promise.all(ids.map((id) => enrichItem(env.DB, testEnv.VECTORS, library, models, id)));
    const { results } = await env.DB.prepare(
      "SELECT name FROM topics WHERE user_id = ? AND deleted_at IS NULL",
    )
      .bind(userId)
      .all<{ name: string }>();
    expect(results.map((r) => subjectIn(r.name)).sort()).toEqual([...SUBJECTS].sort());
    const left = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM items i WHERE i.user_id = ?1 AND NOT EXISTS (SELECT 1 FROM item_topics t WHERE t.item_id = i.id AND t.user_id = ?1)",
    )
      .bind(userId)
      .first<{ n: number }>();
    expect(left?.n).toBe(0);
  });

  it("asks about the Topics nearest to an item before the largest ones", () => {
    const topics = [
      ...Array.from({ length: 30 }, (_, i) => ({ id: `big-${i}`, name: `Big ${i}` })),
      { id: "near", name: "Something Else" },
      { id: "named", name: "Stencil Printing" },
    ];
    const picked = pickTopicCandidates(
      topics,
      [{ name: "Stencil Printers", description: "" }],
      "A text",
      new Map([["near", 3]]),
    ).map((t) => t.id);
    expect(picked.slice(0, 2).sort()).toEqual(["named", "near"]);
    expect(picked).toHaveLength(20);
  });
});
