/**
 * Issue #160: suggestions and cards the Librarian makes on its own must be specific to the owner's
 * library. The primers below are the ones production suggested on 09/12/2026.
 */
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  distinctiveWords,
  isPrimer,
  libraryEvidence,
  quotesPrivateText,
  specificity,
} from "../src/specific";
import { newId } from "../src/util";
import { createUser } from "./helpers";

async function addItem(userId: string, title: string) {
  const id = newId();
  const at = Date.now();
  await env.DB.prepare(
    `INSERT INTO items (id, user_id, type, url, title, status, shelf, shelf_changed_at, touched_at, created_at, updated_at)
     VALUES (?, ?, 'article', ?, ?, 'ready', 'reading', ?, ?, ?, ?)`,
  )
    .bind(id, userId, `https://example.com/${id}`, title, at, at, at, at)
    .run();
  return id;
}

describe("primers", () => {
  it("are what production suggested on 09/12/2026", () => {
    for (const [title, url] of [
      ["What Is Climate Change? | United Nations", "https://www.un.org/en/climatechange/what-is"],
      ["Climate 101 | U.S. Geological Survey", "https://www.usgs.gov/science/climate-101"],
      ["What Is Artificial Intelligence (AI)? | IBM", "https://www.ibm.com/think/topics/ai"],
      ["Artificial intelligence", "https://en.wikipedia.org/wiki/Artificial_intelligence"],
      ["An overview of retrieval", "https://example.com/a"],
      ["Introduction to vector search", "https://example.com/b"],
    ] as const)
      expect(isPrimer(title, url), title).toBe(true);
  });

  it("are not substantial pieces that happen to be about a broad subject", () => {
    for (const [title, url] of [
      ["The Bitter Lesson", "http://www.incompleteideas.net/IncIdeas/BitterLesson.html"],
      ["What we learned running agents in production for a year", "https://example.com/c"],
      ["Rethinking Claude Code best practices", "https://example.com/d"],
      ["Understanding Raft", "https://example.com/e"],
      ["Attention Is All You Need, Explained", "https://example.com/f"],
    ] as const)
      expect(isPrimer(title, url), title).toBe(false);
  });
});

describe("specificity", () => {
  it("refuses a reason that could be about anyone's library, and passes one that names the owner's", async () => {
    const { id: userId } = await createUser();
    const bitter = await addItem(userId, "The Bitter Lesson");
    const topics = ["Artificial Intelligence", "Climate Change"];
    const refs = [{ type: "item", id: bitter }];

    // Tied to nothing.
    expect(
      await specificity(env.DB, userId, {
        words: "An overview of AI, its definition, and applications.",
        refs: [],
        topicNames: topics,
      }),
    ).toMatch(/builds on/);
    // Tied to an item, but the words only name the Topic.
    expect(
      await specificity(env.DB, userId, {
        words: "More on artificial intelligence and its applications.",
        refs,
        topicNames: topics,
      }),
    ).toMatch(/never says which/);
    // Names what in the item it builds on.
    expect(
      await specificity(env.DB, userId, {
        words: "Sutton's bitter lesson, revisited with 2026 scaling results.",
        refs,
        topicNames: topics,
      }),
    ).toBeNull();
    // A connection needs two things to connect.
    expect(
      await specificity(env.DB, userId, {
        words: "The bitter lesson again.",
        refs,
        minAnchors: 2,
      }),
    ).toMatch(/at least 2/);
    // A connection names both things it connects.
    const scaling = await addItem(userId, "Scaling laws for neural language models");
    expect(
      await specificity(env.DB, userId, {
        words: "The bitter lesson again.",
        refs: [...refs, { type: "item", id: scaling }],
        minAnchors: 2,
      }),
    ).toMatch(/never says which/);
    expect(
      await specificity(env.DB, userId, {
        words: "The bitter lesson is what the scaling laws measure.",
        refs: [...refs, { type: "item", id: scaling }],
        minAnchors: 2,
      }),
    ).toBeNull();
    // An anchor with nothing distinctive in it is not mentioned by any text.
    const notes = await addItem(userId, "Overview");
    expect(
      await specificity(env.DB, userId, {
        words: "Something entirely unrelated.",
        refs: [{ type: "item", id: notes }],
      }),
    ).toMatch(/never says which/);
    // An item named only by a Topic's words is mentioned by naming it.
    const kube = await addItem(userId, "Kubernetes");
    expect(
      await specificity(env.DB, userId, {
        words: "Your Kubernetes save now has a counterpoint.",
        refs: [{ type: "item", id: kube }],
        topicNames: ["Kubernetes"],
      }),
    ).toBeNull();
    // An acronym is a distinctive word.
    const rag = await addItem(userId, "RAG");
    expect(
      await specificity(env.DB, userId, {
        words: "A RAG evaluation that answers your save.",
        refs: [{ type: "item", id: rag }],
      }),
    ).toBeNull();
    const go = await addItem(userId, "Why Go?");
    expect(
      await specificity(env.DB, userId, {
        words: "A rebuttal to your Go essay.",
        refs: [{ type: "item", id: go }],
      }),
    ).toBeNull();
    const future = await addItem(userId, "The Future of Work");
    expect(
      await specificity(env.DB, userId, {
        words: "A sequel to The Future of Work, with 2026 data.",
        refs: [{ type: "item", id: future }],
      }),
    ).toBeNull();
    // Someone else's item is not an anchor.
    const other = await createUser();
    const theirs = await addItem(other.id, "The Bitter Lesson");
    expect(
      await specificity(env.DB, userId, {
        words: "The bitter lesson again.",
        refs: [{ type: "item", id: theirs }],
      }),
    ).toMatch(/builds on/);
  });

  it("does not hold an English card against material in a script it cannot match", async () => {
    const { id: userId } = await createUser();
    const chinese = await addItem(userId, "深度学习的未来");
    const german = await addItem(userId, "Die Zukunft der Arbeit");
    expect(
      await specificity(env.DB, userId, {
        words: "This essay predicts where deep learning goes next.",
        refs: [{ type: "item", id: chinese }],
      }),
    ).toBeNull();
    // Latin-script material is still checked.
    expect(
      await specificity(env.DB, userId, {
        words: "A piece about something else entirely.",
        refs: [{ type: "item", id: german }],
      }),
    ).toMatch(/never says which/);
    expect(
      await specificity(env.DB, userId, {
        words: "Answers Die Zukunft der Arbeit on remote work.",
        refs: [{ type: "item", id: german }],
      }),
    ).toBeNull();
  });

  it("matches plurals and ignores the vocabulary of generic suggestions", () => {
    expect([...distinctiveWords("Both are about queues and retries.")]).toEqual(["queue", "retry"]);
    expect([...distinctiveWords("Zukünftige Küche")]).toEqual(["zukunftige", "kuche"]);
    expect([
      ...distinctiveWords("An overview of the topic, its key concepts and applications"),
    ]).toEqual([]);
  });
});

describe("evidence", () => {
  it("shows a run the owner's items and highlights with the ids it cites", async () => {
    const { id: userId } = await createUser();
    expect(await libraryEvidence(env.DB, userId)).toBe("(the library holds nothing yet)");
    const item = await addItem(userId, "All Code Is Slop (Except Mine)");
    const at = Date.now();
    const highlight = newId();
    await env.DB.prepare(
      `INSERT INTO highlights (id, user_id, item_id, quote, prefix, suffix, created_at, updated_at)
       VALUES (?, ?, ?, 'Taste is the bottleneck now.', '', '', ?, ?)`,
    )
      .bind(highlight, userId, item, at, at)
      .run();
    const evidence = await libraryEvidence(env.DB, userId);
    expect(evidence).toContain(
      `[item:${item}] “All Code Is Slop (Except Mine)” (reading; 1 highlights)`,
    );
    expect(evidence).toContain(`[highlight:${highlight}] in [item:${item}]`);
    expect(evidence).toContain("“Taste is the bottleneck now.”");
    // An item marked "do not process" is never shown, nor its highlights (#244).
    await env.DB.prepare("UPDATE items SET do_not_process = 1 WHERE id = ?").bind(item).run();
    const withheld = await libraryEvidence(env.DB, userId);
    expect(withheld).not.toContain(item);
    expect(withheld).not.toContain("Taste is the bottleneck");
    await env.DB.prepare("UPDATE items SET do_not_process = 0 WHERE id = ?").bind(item).run();
    // Material on an avoided subject is never shown, nor its highlights; whole words only.
    expect(await libraryEvidence(env.DB, userId, ["lop", "ai"])).toContain(item);
    const hidden = await libraryEvidence(env.DB, userId, ["slop"]);
    expect(hidden).not.toContain(item);
    expect(hidden).not.toContain(highlight);
    expect(hidden).toMatch(/avoids or excludes/);
    // A highlight on an item outside the recent window is checked against its item's Topics.
    const topic = newId();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO topics (id, user_id, name, created_at, updated_at) VALUES (?, ?, 'Crypto', ?, ?)",
      ).bind(topic, userId, at, at),
      env.DB.prepare(
        "INSERT INTO item_topics (id, user_id, item_id, topic_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      ).bind(newId(), userId, item, topic, at, at),
    ]);
    for (let i = 0; i < 50; i++) await addItem(userId, `Newer item ${i}`);
    const crypto = await libraryEvidence(env.DB, userId, ["crypto"]);
    expect(crypto).not.toContain(highlight);
  });

  it("keeps the owner's passages out of web searches", async () => {
    const { id: userId } = await createUser();
    const item = await addItem(userId, "A long essay");
    const at = Date.now();
    await env.DB.prepare(
      `INSERT INTO highlights (id, user_id, item_id, quote, prefix, suffix, created_at, updated_at)
       VALUES (?, ?, ?, 'Most of what we call engineering judgement is pattern matching on past outages.', '', '', ?, ?)`,
    )
      .bind(newId(), userId, item, at, at)
      .run();
    expect(
      await quotesPrivateText(
        env.DB,
        userId,
        "what we call engineering judgement is pattern matching",
      ),
    ).toBe(true);
    expect(
      await quotesPrivateText(env.DB, userId, "engineering judgement outages postmortems"),
    ).toBe(false);
  });
});
