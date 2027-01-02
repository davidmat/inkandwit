import { env } from "cloudflare:test";
import { SearchResponse } from "@library/schema";
import { beforeEach, describe, expect, it } from "vitest";
import { syncTopicPages } from "../src/encyclopedia/compile";
import { embedPage } from "../src/encyclopedia/embed";
import {
  indexStatements,
  pageSnippet,
  search,
  snippet,
  TYPING_PATIENCE,
  withoutTitle,
} from "../src/search";
import { looseQuery, stem, tellingWords } from "../src/search-words";
import { newId } from "../src/util";
import { call, createUser, drainQueue, resetModels, testEnv, vectors } from "./helpers";
import { article, clearQueue, highlightPassage, saveAndProcess } from "./intelligence";
import { counting } from "./load/counting";
import { type FakeGateway, fakeEmbedding } from "./models";

let gateway: FakeGateway;
beforeEach(() => {
  gateway = resetModels();
  clearQueue();
});

async function find(cookie: string, query: Record<string, string>) {
  const response = await call(`/search?${new URLSearchParams(query)}`, { cookie });
  expect(response.status).toBe(200);
  return SearchResponse.parse(await response.json());
}

const GO = article("Errors are values", [
  "In Go, errors are values, and a program can program with them like any other value.",
  "The scanner type keeps the error until the end of the loop, which removes repetition.",
]);
const RUST = article("Ownership", [
  "Rust ownership rules decide when memory is freed in a programming language without a garbage collector.",
  "Each value has one owner, and it goes away when its owner does.",
]);
const FRENCH = article("Recherche dichotomique", [
  "La recherche dichotomique divise l'intervalle de recherche par deux à chaque étape.",
  "Elle demande un tableau trié et trouve la valeur en peu de comparaisons.",
]);

describe("search", () => {
  it("finds items, highlights, notes and concept pages by keyword", async () => {
    const { cookie } = await createUser();
    const go = await saveAndProcess(cookie, "https://go.dev/blog/errors-are-values", GO);
    await saveAndProcess(cookie, "https://doc.rust-lang.org/book/ownership", RUST);
    const { highlight } = await highlightPassage(
      cookie,
      go,
      "The scanner type keeps the error until the end of the loop",
      "A pattern worth stealing for parsers",
    );

    const items = await find(cookie, { q: "ownership garbage" });
    expect(items.results[0]).toMatchObject({ kind: "item", title: "Ownership" });
    // A keyword hit's snippet is the text around the match, read with it (#265).
    expect(items.results[0]?.snippet).toContain("garbage collector");

    const highlights = await find(cookie, { q: "scanner", kind: "highlight" });
    expect(highlights.results.map((r) => r.id)).toEqual([highlight.id]);
    expect(highlights.results[0]?.matchedBy).toContain("keyword");

    const notes = await find(cookie, { q: "stealing parsers" });
    expect(notes.results.map((r) => r.kind)).toContain("note");

    // Prefix matching on the last word, so search works while typing.
    const typing = await find(cookie, { q: "garb" });
    expect(typing.results[0]?.title).toBe("Ownership");
  });

  it("says which page a note on a page is written on, so that its result opens it (#880)", async () => {
    const { cookie, id: userId } = await createUser();
    const at = Date.now();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO pages (id, user_id, kind, title, revision, created_at, updated_at) VALUES ('noted-page', ?, 'concept', 'Calm software', 1, ?, ?)",
      ).bind(userId, at, at),
      env.DB.prepare(
        "INSERT INTO notes (id, user_id, target_type, target_id, body, created_at, updated_at) VALUES ('page-note', ?, 'concept_page', 'noted-page', 'Ask about the tamarind example', ?, ?)",
      ).bind(userId, at, at),
      env.DB.prepare(
        "INSERT INTO search_index (title, body, user_id, kind, target_id, item_id) VALUES ('', 'Ask about the tamarind example', ?, 'note', 'page-note', '')",
      ).bind(userId),
    ]);
    const { results } = await find(cookie, { q: "tamarind" });
    expect(results.find((r) => r.kind === "note")).toMatchObject({
      id: "page-note",
      itemId: null,
      pageId: "noted-page",
      title: "Calm software",
    });
  });

  it("shows the words around a match found without its accents, not the summary (#265)", async () => {
    const { cookie } = await createUser();
    const id = await saveAndProcess(
      cookie,
      "https://fr.wikipedia.org/wiki/Recherche_dichotomique",
      FRENCH,
    );
    const { results } = await find(cookie, { q: "etape", kind: "item" });
    const hit = results.find((r) => r.id === id);
    expect(hit?.matchedBy).toContain("keyword");
    expect(hit?.snippet).toContain("chaque étape");
    expect(hit?.snippet).not.toContain("\u0002");
  });

  it("does not open an item's excerpt with the title its result shows (#499)", async () => {
    const { cookie } = await createUser();
    const id = await saveAndProcess(
      cookie,
      "https://fr.wikipedia.org/wiki/Recherche_dichotomique",
      FRENCH,
    );
    const { results } = await find(cookie, { q: "intervalle", kind: "item" });
    const hit = results.find((r) => r.id === id);
    expect(hit?.title).toBe("Recherche dichotomique");
    expect(hit?.snippet).toMatch(/^La recherche dichotomique divise/);
  });

  it("takes only a whole title off the start of an item's text (#499)", () => {
    expect(withoutTitle("Risograph Risograph is a brand of duplicator", "Risograph")).toBe(
      "Risograph is a brand of duplicator",
    );
    expect(withoutTitle("Risographs are printers", "Risograph")).toBe("Risographs are printers");
    expect(withoutTitle("Something else", "Risograph")).toBe("Something else");
    expect(withoutTitle("C++ is a language", "C")).toBe("C++ is a language");
    expect(withoutTitle("Node.js runs JavaScript", "Node")).toBe("Node.js runs JavaScript");
    expect(withoutTitle("Risograph: a printer", "Risograph")).toBe("a printer");
  });

  it("shows an Encyclopedia page's excerpt as plain words (#499)", () => {
    const body = [
      "A short summary [item:i1].",
      "## Summary",
      "Risograph is a **Japanese** digital duplicator [item:abc-1] [highlight:h2].",
      "[figure:h3]",
      "## History of stencils",
      "- It was made by [Riso Kagaku](https://example.test) in 1986 [note:n1].",
    ].join("\n");
    const prose = pageSnippet(body, "duplicator");
    expect(prose).toBe(
      "A short summary. Risograph is a Japanese digital duplicator. It was made by Riso Kagaku in 1986.",
    );
    // Lone marks are a word's own: only paired ones are emphasis.
    expect(pageSnippet("Run `make` with *two* or 2 * 3 jobs in snake__case.", "jobs")).toBe(
      "Run make with two or 2 * 3 jobs in snake__case.",
    );
    expect(pageSnippet("Keep snake__case and __init__ files, and __this__.", "files")).toBe(
      "Keep snake__case and init files, and this.",
    );
    // A word found only in a heading still shows, around that heading.
    expect(pageSnippet(body, "stencils")).toContain("History of stencils");
    for (const excerpt of [prose, pageSnippet(body, "stencils"), pageSnippet(body, "nothing")]) {
      expect(excerpt).not.toMatch(/##|\[(item|highlight|note|figure):|\*\*|\]\(/);
    }
  });

  it("finds by meaning when no keyword matches, across languages", async () => {
    const { cookie } = await createUser();
    // The stand-in embedding treats these words as the same meaning.
    gateway.synonyms = { binary: "dichotomique", search: "recherche" };
    const id = await saveAndProcess(
      cookie,
      "https://fr.wikipedia.org/wiki/Recherche_dichotomique",
      FRENCH,
    );
    const { results, meaning } = await find(cookie, { q: "binary search" });
    expect(meaning).toBe(true);
    const hit = results.find((r) => r.id === id);
    expect(hit?.matchedBy).toEqual(["meaning"]);
    // Found by meaning alone, an item shows its summary (#265).
    const summary = await env.DB.prepare(
      "SELECT data FROM renditions WHERE item_id = ? AND kind = 'summary' AND deleted_at IS NULL",
    )
      .bind(id)
      .first<{ data: string }>();
    expect(summary).not.toBeNull();
    expect(hit?.snippet).toBe(
      snippet("", "binary search", String(JSON.parse(summary?.data ?? '""'))),
    );
  });

  it("filters by type, Topic and Collection", async () => {
    const { cookie } = await createUser();
    const go = await saveAndProcess(cookie, "https://go.dev/blog/errors-are-values", GO);
    gateway.renditions = { ...gateway.renditions, topics: ["Systems Programming"] };
    gateway.answers.topic_ = { noul: 0.01 };
    const rust = await saveAndProcess(cookie, "https://github.com/rust-lang/book", RUST);

    // Type: the Rust page was saved from a repository URL.
    expect((await find(cookie, { q: "program", type: "repo" })).results.map((r) => r.id)).toEqual([
      rust,
    ]);

    const topics = (await (await call("/topics", { cookie })).json()) as {
      topics: { id: string; name: string }[];
    };
    const systems = topics.topics.find((t) => t.name === "Systems Programming");
    if (!systems) throw new Error("no Topic");
    const byTopic = await find(cookie, { q: "ownership", topic: systems.id });
    expect(byTopic.results.map((r) => r.id)).toEqual([rust]);
    expect((await find(cookie, { q: "errors", topic: systems.id })).results).toEqual([]);

    const created = (await (
      await call("/collections", { method: "POST", cookie, body: JSON.stringify({ name: "Go" }) })
    ).json()) as { id: string };
    await call(`/collections/${created.id}/items`, {
      method: "POST",
      cookie,
      body: JSON.stringify({ itemId: go }),
    });
    expect((await find(cookie, { q: "program" })).results.map((r) => r.id).sort()).toEqual(
      [go, rust].sort(),
    );
    const byCollection = await find(cookie, { q: "program", collection: created.id });
    expect(byCollection.results.map((r) => r.id)).toEqual([go]);
  });

  it("never returns another user's things", async () => {
    const alice = await createUser("Alice");
    const bob = await createUser("Bob");
    await saveAndProcess(alice.cookie, "https://go.dev/blog/errors-are-values", GO);
    await drainQueue();
    expect((await find(bob.cookie, { q: "errors values" })).results).toEqual([]);
  });

  /** Items written straight into the library and its index: a ranking needs many of them. */
  async function shelve(userId: string, texts: { title: string; body: string }[]) {
    const ids: string[] = [];
    for (const { title, body } of texts) {
      const id = newId();
      ids.push(id);
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO items (id, user_id, type, title, url, status, created_at, updated_at)
           VALUES (?1, ?2, 'article', ?3, 'https://example.com/' || ?1, 'ready', 1, 1)`,
        ).bind(id, userId, title),
        ...indexStatements(env.DB, userId, "item", id, id, title, body),
      ]);
    }
    return ids;
  }
  /** Nothing is found by meaning: what is left is what the words alone find. */
  const withoutMeaning = () => {
    gateway.answers = {};
    const run = gateway.runner;
    gateway.runner = async (model, body, workload) => {
      if (workload === "embed") throw new Error("429 from the model");
      return run(model, body, workload);
    };
  };

  it("answers by keyword when the model or the vector index fails (#1035)", async () => {
    const { id, cookie } = await createUser();
    await shelve(id, [{ title: "Ownership", body: "Rules decide when memory is freed." }]);
    withoutMeaning();
    const failed = await find(cookie, { q: "memory freed" });
    expect(failed.meaning).toBe(false);
    expect(failed.results.map((r) => r.title)).toEqual(["Ownership"]);

    gateway = resetModels();
    const broken = {
      query: async () => {
        throw new Error("the index is away");
      },
    };
    const response = await call(
      "/search?q=memory+freed",
      { cookie },
      { ...testEnv, VECTORS: broken as unknown as VectorizeIndex },
    );
    const away = SearchResponse.parse(await response.json());
    expect(away.meaning).toBe(false);
    expect(away.results.map((r) => r.title)).toEqual(["Ownership"]);
  });

  it("does not wait for a model that does not answer (#1035)", async () => {
    const { id, cookie } = await createUser();
    await shelve(id, [{ title: "Ownership", body: "Rules decide when memory is freed." }]);
    gateway.runner = () => new Promise(() => {});
    const from = Date.now();
    const { meaning, results } = await find(cookie, { q: "memory freed" });
    expect(Date.now() - from).toBeLessThan(TYPING_PATIENCE + 2_000);
    expect(meaning).toBe(false);
    expect(results).toHaveLength(1);
  });

  it("describes a page of results in a handful of statements (#1035)", async () => {
    const { id } = await createUser();
    await shelve(
      id,
      Array.from({ length: 40 }, (_, n) => ({
        title: `Harbour ${n}`,
        body: "The harbour at dusk",
      })),
    );
    const counted = counting(env.DB);
    const { results } = await search(
      counted.db,
      testEnv.VECTORS,
      null,
      id,
      "harbour dusk",
      { skipWithheld: true },
      30,
    );
    expect(results).toHaveLength(30);
    expect(counted.take().statements).toBeLessThanOrEqual(3);
  });

  it("finds a text by a question, a plural and most of its words, without meaning (#1036)", async () => {
    const { id, cookie } = await createUser();
    await shelve(id, [
      { title: "Spirit duplicator", body: "One ditto master yields about forty good copies." },
      { title: "Backpressure", body: "A queue that fills tells its producer to slow down." },
      { title: "Gardens", body: "Tomatoes want sun, water and a stake to lean on." },
    ]);
    withoutMeaning();
    const titles = async (q: string) => (await find(cookie, { q })).results.map((r) => r.title);
    expect(await titles("how many copies can you get from one ditto master?")).toEqual([
      "Spirit duplicator",
    ]);
    expect(await titles("queues")).toEqual(["Backpressure"]);
    expect(await titles("tomatoes sun water stake greenhouse")).toEqual(["Gardens"]);
    // One word of three is not most of them, and what nothing answers finds nothing.
    expect(await titles("sourdough water ratio")).toEqual([]);
  });

  it("puts a text with every word above one with most of them (#1036)", async () => {
    const { id, cookie } = await createUser();
    await shelve(id, [
      { title: "Bloom filter filter filter", body: "Bloom filter, filter, filter, positive." },
      {
        title: "Notes",
        body: `${"Other matters entirely. ".repeat(40)} A bloom filter has a false positive rate.`,
      },
    ]);
    withoutMeaning();
    const { results } = await find(cookie, { q: "bloom filter false positive rate" });
    expect(results.map((r) => r.title)).toEqual(["Notes", "Bloom filter filter filter"]);
  });

  it("knows small words, and the other forms of a word", () => {
    expect(tellingWords("How does Go handle the errors?")).toEqual(["go", "handle", "errors"]);
    // A query of small words only is about them.
    expect(tellingWords("to be or not to be")).toEqual(["to", "be", "or", "not"]);
    // Small in German or Dutch, and what an English search is about.
    expect(tellingWords("war and peace")).toEqual(["war", "peace"]);
    expect(tellingWords("how to die well")).toEqual(["die", "well"]);
    expect(tellingWords("Wie war das Wetter")).toEqual(["wetter"]);
    expect(tellingWords("de prijs van een huis")).toEqual(["prijs", "huis"]);
    expect(
      ["queues", "libraries", "boxes", "printing", "glass", "status", "gas"].map(stem),
    ).toEqual(["queue", "librar", "box", "print", "glass", "status", "gas"]);
    // What the first query already asks is not asked twice.
    expect(looseQuery("garb")).toBeNull();
    expect(looseQuery("app store")).toEqual({
      words: ['("app" OR "apps")', '"store"*'],
      need: 2,
    });
  });

  it("looks through everything a Topic holds when narrowed to it (#1039)", async () => {
    const { id, cookie } = await createUser();
    await shelve(
      id,
      Array.from({ length: 200 }, (_, n) => ({ title: `Harbour ${n}`, body: "harbour harbour" })),
    );
    const three = await shelve(
      id,
      Array.from({ length: 3 }, (_, n) => ({
        title: `Port ${n}`,
        body: `${"Ships and cranes and cargo. ".repeat(60)} One harbour.`,
      })),
    );
    const topic = newId();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO topics (id, user_id, name, created_at, updated_at) VALUES (?, ?, 'Ports', 1, 1)",
      ).bind(topic, id),
      ...three.map((itemId) =>
        env.DB.prepare(
          "INSERT INTO item_topics (id, user_id, item_id, topic_id, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)",
        ).bind(newId(), id, itemId, topic),
      ),
    ]);
    withoutMeaning();
    const { results } = await find(cookie, { q: "harbour", topic });
    expect(results.map((r) => r.id).sort()).toEqual([...three].sort());
  });

  it("never shows a page nothing is written on, and takes its vector away (#1037)", async () => {
    const { id, cookie } = await createUser();
    gateway.renditions = { ...gateway.renditions, topics: ["Printing Technology"] };
    gateway.answers.topic_ = { noul: 0.01 };
    await saveAndProcess(cookie, "https://go.dev/blog/errors-are-values", GO);
    await call("/topics", { cookie });
    await syncTopicPages(env.DB, id);
    const page = await env.DB.prepare(
      "SELECT id, title FROM pages WHERE user_id = ? AND kind = 'topic'",
    )
      .bind(id)
      .first<{ id: string; title: string }>();
    if (!page) throw new Error("no Topic page");
    const key = `${id}|page:${page.id}`;
    const [vector] = [fakeEmbedding(page.title)];
    vectors.vectors.set(key, { id: `page:${page.id}`, values: vector, namespace: id });
    const pages = async () =>
      (await find(cookie, { q: page.title })).results.filter((r) => r.kind === "page");
    expect((await pages()).filter((r) => r.id === page.id)).toEqual([]);
    await embedPage(testEnv, id, page.id);
    expect(vectors.vectors.has(key)).toBe(false);

    await env.DB.prepare("UPDATE pages SET body = 'Presses and inks.' WHERE id = ?")
      .bind(page.id)
      .run();
    await embedPage(testEnv, id, page.id);
    expect(vectors.vectors.has(key)).toBe(true);
    expect((await pages()).map((r) => r.id)).toContain(page.id);
  });

  it("rejects an empty query", async () => {
    const { cookie } = await createUser();
    expect((await call("/search?q=", { cookie })).status).toBe(400);
  });
});
