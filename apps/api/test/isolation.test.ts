/**
 * Every library stays private (milestone 19, issue #55). Alice's library holds one of everything,
 * and every text in it carries a word found nowhere else, the canary. Bob then calls every route
 * of the contract with Alice's ids. He gets "not found" (never "forbidden", which would confirm
 * the thing exists), the canary and Alice's ids are in nothing he receives or owns afterwards,
 * and no row of Alice's has changed.
 *
 * The guards: a route added to the contract fails here until it is covered, which for a route
 * with a parameter means Alice owns a thing of that kind (`OWNED`), and for a route with a body
 * means a body that points at Alice's things (`BODIES`).
 */
import { env } from "cloudflare:test";
import { CONTRACT, type Operation } from "@library/schema/contract";
import { beforeAll, describe, expect, it } from "vitest";
import { newId } from "../src/util";
import { newVapidKey } from "../src/web-push";
import { call, createUser, drainQueue, queued, settleBackground, testEnv } from "./helpers";

const CANARY = "zyxquartzcanary";

const PAGE = `<!doctype html><html lang="en"><head><title>${CANARY} on keeping things</title></head><body>
<article><h1>${CANARY} on keeping things</h1>
${Array.from({ length: 6 }, (_, i) => `<p>Paragraph ${i} of a private article about ${CANARY}, long enough to pass the quality check of the extractor.</p>`).join("\n")}
</article></body></html>`;

/** What Alice owns: the id that stands in for each parameter, by the route it is in. */
interface Library {
  item: string;
  highlight: string;
  note: string;
  collection: string;
  link: string;
  topic: string;
  page: string;
  comment: string;
  source: string;
  entry: string;
  activity: string;
  card: string;
  chat: string;
  acquisition: string;
  memory: string;
  pitch: string;
  draft: string;
  device: string;
}

/**
 * Which of Alice's things a route's parameters name, by the start of its path. A new route with a
 * parameter needs a line here, and Alice a thing of that kind in `seed`.
 */
const OWNED: [prefix: string, params: Record<string, keyof Library | "literal">][] = [
  ["/items/{id}/assets/{name}", { id: "item", name: "literal" }],
  ["/collections/{id}/items/{itemId}", { id: "collection", itemId: "item" }],
  ["/webmcp/items/{id}", { id: "item" }],
  ["/webmcp/pages/{id}", { id: "page" }],
  ["/items/{id}", { id: "item" }],
  ["/highlights/{id}", { id: "highlight" }],
  ["/notes/{id}", { id: "note" }],
  ["/collections/{id}", { id: "collection" }],
  ["/links/{id}", { id: "link" }],
  ["/topics/{id}", { id: "topic" }],
  ["/pages/{id}", { id: "page" }],
  ["/comments/{id}", { id: "comment" }],
  ["/sources/{id}", { id: "source" }],
  ["/entries/{id}", { id: "entry" }],
  ["/activity/{id}", { id: "activity" }],
  ["/cards/{id}", { id: "card" }],
  ["/chat/{id}", { id: "chat" }],
  ["/acquisitions/{id}", { id: "acquisition" }],
  ["/memories/{id}", { id: "memory" }],
  ["/pitches/{id}", { id: "pitch" }],
  ["/drafts/{id}", { id: "draft" }],
  ["/push/devices/{id}", { id: "device" }],
];

/** How Bob's call must end. */
type Outcome =
  /** Alice's thing is named and Bob is told it does not exist. */
  | "not found"
  /** The call names nothing of Alice's: it may succeed, on Bob's own library. */
  | "own";

/**
 * The body Bob sends to each route that takes one, pointing at Alice's things wherever the body
 * can name a thing. A new route with a body needs a line here.
 */
const BODIES: Record<string, (a: Library) => { body: unknown; outcome?: Outcome; query?: string }> =
  {
    save: () => ({ body: { url: "https://example.com/bobs-own" } }),
    upload: () => ({ body: null }),
    updateItem: () => ({ body: { doNotProcess: true } }),
    moveToShelf: () => ({ body: { shelf: "reference" } }),
    saveProgress: () => ({ body: { fraction: 0.5 } }),
    createHighlight: () => ({ body: { quote: "Paragraph 1", prefix: "", suffix: "" } }),
    createCapture: () => ({ body: { kind: "image", source: "https://example.com/picture.png" } }),
    addNote: (a) => ({
      body: { targetType: "item", targetId: a.item, body: "Bob's note" },
      outcome: "not found",
    }),
    editNote: () => ({ body: { body: "Bob's words" } }),
    createCollection: () => ({ body: { name: "Bob's own" } }),
    updateCollection: () => ({ body: { name: "Bob's name" } }),
    addToCollection: (a) => ({ body: { itemId: a.item } }),
    setItemCollections: (a) => ({ body: { collectionIds: [a.collection] } }),
    updateLink: () => ({ body: { dismissed: true } }),
    commentOnPage: () => ({ body: { kind: "question", body: "Bob's comment" } }),
    replyToComment: () => ({ body: { body: "Bob's reply" } }),
    subscribe: () => ({
      body: { kind: "rss", address: "https://example.com/bob.xml", settings: {} },
    }),
    importSources: () => ({ body: null }),
    updateSource: () => ({ body: { name: "Bob's name" } }),
    markAllRead: (a) => ({ body: { source: a.source, before: Date.now() + 86_400_000 } }),
    markEntryRead: () => ({ body: { read: true } }),
    actOnCard: () => ({ body: { action: "done" } }),
    sendChat: () => ({ body: { body: `What do I hold about ${CANARY}?` } }),
    updateMembership: () => ({ body: { notes: "Bob's notes" } }),
    correctInterest: () => ({ body: { kind: "topic", key: "bob", correction: 1 } }),
    addMemory: () => ({ body: { kind: "fact", body: "Bob likes maps" } }),
    updateMemory: () => ({ body: { body: "Bob's memory" } }),
    createDraft: () => ({ body: { format: "article", title: "Bob's own draft" } }),
    updateDraft: () => ({ body: { title: "Bob's draft" } }),
    publishDraft: () => ({ body: { url: "https://example.com/bob" } }),
    webmcpSave: () => ({ body: { url: "https://example.com/bobs-webmcp", reason: "test" } }),
    webmcpHighlight: () => ({ body: { quote: "Paragraph 1", reason: "test" } }),
    webmcpNote: () => ({ body: { body: "Bob's note", reason: "test" } }),
    webmcpComment: () => ({ body: { kind: "question", body: "Bob's comment", reason: "test" } }),
    webmcpAsk: () => ({ body: { question: `What do I hold about ${CANARY}?` } }),
    addPushDevice: () => ({
      body: {
        endpoint: "https://fcm.googleapis.com/fcm/send/bob",
        keys: { p256dh: "BObs", auth: "bobs" },
        timeZone: "Europe/Brussels",
        name: "Bob's phone",
      },
    }),
  };

/** Routes whose query Bob points at Alice's things. */
const QUERIES: Record<string, (a: Library) => string> = {
  search: () => `?q=${CANARY}`,
  listItems: (a) => `?collection=${a.collection}`,
  entries: (a) => `?source=${a.source}`,
  pages: () => `?q=${CANARY}`,
  changes: () => "?cursor=0",
  deleteItem: () => "?permanent=true",
  entryContent: () => "?fetch=false",
};

const db = env.DB;

async function insert(table: string, row: Record<string, unknown>): Promise<void> {
  const columns = Object.keys(row);
  await db
    .prepare(
      `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
    )
    .bind(...Object.values(row))
    .run();
}

/** One of everything, with the canary in every text. */
async function seed(alice: { id: string; cookie: string }): Promise<Library> {
  const at = Date.now();
  const own = { user_id: alice.id, created_at: at, updated_at: at };
  queued.length = 0;
  const saved = await call("/items", {
    method: "POST",
    cookie: alice.cookie,
    body: JSON.stringify({ url: `https://example.com/${CANARY}`, html: PAGE }),
  });
  const { id: item } = (await saved.json()) as { id: string };
  await drainQueue();
  await settleBackground();

  const library: Library = {
    item,
    highlight: newId(),
    note: newId(),
    collection: newId(),
    link: newId(),
    topic: newId(),
    page: newId(),
    comment: newId(),
    source: newId(),
    entry: newId(),
    activity: newId(),
    card: newId(),
    chat: newId(),
    acquisition: newId(),
    memory: newId(),
    pitch: newId(),
    draft: newId(),
    device: newId(),
  };
  const relation = newId();
  await insert("highlights", {
    id: library.highlight,
    item_id: item,
    quote: `${CANARY} quote`,
    prefix: "",
    suffix: "",
    ...own,
  });
  await insert("notes", {
    id: library.note,
    item_id: item,
    target_type: "highlight",
    target_id: library.highlight,
    body: `${CANARY} note`,
    ...own,
  });
  await insert("collections", {
    id: library.collection,
    name: `${CANARY} shelf`,
    used_at: at,
    ...own,
  });
  await insert("collection_items", {
    id: newId(),
    collection_id: library.collection,
    item_id: item,
    ...own,
  });
  await insert("topics", { id: library.topic, name: `${CANARY} topic`, ...own });
  await insert("item_topics", { id: newId(), item_id: item, topic_id: library.topic, ...own });
  await insert("relation_types", {
    id: relation,
    key: `${CANARY}-relation`,
    name: `${CANARY} relation`,
    definition: `${CANARY} definition`,
    added_by: "librarian",
    ...own,
  });
  await insert("links", {
    id: library.link,
    source_type: "highlight",
    source_id: library.highlight,
    target_type: "item",
    target_id: item,
    relation_type_id: relation,
    explanation: `${CANARY} explanation`,
    evidence: "[]",
    confidence: 0.9,
    decided_by: "decision",
    ...own,
  });
  await insert("pages", {
    id: library.page,
    kind: "concept",
    title: `${CANARY} page`,
    summary: `${CANARY} summary`,
    body: `${CANARY} body [item:${item}]`,
    revision: 1,
    ...own,
  });
  await insert("page_comments", {
    id: library.comment,
    page_id: library.page,
    kind: "question",
    body: `${CANARY} comment`,
    author: "owner",
    state: "open",
    ...own,
  });
  await insert("sources", {
    id: library.source,
    kind: "rss",
    address: `https://example.com/${CANARY}.xml`,
    title: `${CANARY} feed`,
    status: "ok",
    next_check_at: at + 86_400_000,
    ...own,
  });
  await insert("entries", {
    id: library.entry,
    source_id: library.source,
    key: `${CANARY}-1`,
    url: `https://example.com/${CANARY}/entry`,
    title: `${CANARY} entry`,
    sort_at: at,
    expires_at: at + 86_400_000,
    ...own,
  });
  await insert("entry_contents", {
    entry_id: library.entry,
    user_id: alice.id,
    origin: "feed",
    blocks: JSON.stringify([{ type: "paragraph", text: `${CANARY} entry text` }]),
    words: 3,
    created_at: at,
  });
  await insert("activities", {
    id: library.activity,
    role: "librarian",
    action: "tag",
    target_type: "item",
    target_id: item,
    summary: `${CANARY} activity`,
    reason: `${CANARY} reason`,
    undo: JSON.stringify([]),
    ...own,
  });
  await insert("cards", {
    id: library.card,
    kind: "insight",
    body: `${CANARY} card`,
    fades_at: at + 86_400_000,
    ...own,
  });
  await insert("chat_messages", {
    id: library.chat,
    author: "librarian",
    body: `${CANARY} answer`,
    status: "done",
    ...own,
  });
  await insert("acquisitions", {
    id: library.acquisition,
    url: `https://example.com/${CANARY}/suggested`,
    title: `${CANARY} suggestion`,
    reason: `${CANARY} reason`,
    origin: "web_search",
    state: "pending",
    ...own,
  });
  await insert("owner_memories", {
    id: library.memory,
    kind: "fact",
    body: `${CANARY} memory`,
    state: "current",
    source_type: "owner",
    ...own,
  });
  await insert("pitches", {
    id: library.pitch,
    run_id: newId(),
    angle: `${CANARY} angle`,
    why_now: `${CANARY} why`,
    format: "article",
    topic: `${CANARY} topic`,
    claims: "[]",
    support: "[]",
    state: "ready",
    checks: "{}",
    ...own,
  });
  await insert("drafts", {
    id: library.draft,
    pitch_id: library.pitch,
    format: "article",
    topic: `${CANARY} topic`,
    title: `${CANARY} draft`,
    body: `${CANARY} draft body`,
    ...own,
  });
  await insert("push_devices", {
    id: library.device,
    user_id: alice.id,
    endpoint: `https://push.example.com/${CANARY}`,
    p256dh: "key",
    auth: "auth",
    time_zone: "Europe/Brussels",
    name: `${CANARY} phone`,
    created_at: at,
  });
  await insert("memberships", {
    user_id: alice.id,
    settings: JSON.stringify({ interests: [`${CANARY} interest`] }),
    notes: `${CANARY} notes to the Librarian`,
    created_at: at,
    updated_at: at,
  });
  return library;
}

/** Every table that holds rows of one person. */
async function personalTables(): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT m.name AS name FROM sqlite_master m JOIN pragma_table_info(m.name) c
       WHERE m.type = 'table' AND c.name = 'user_id' AND m.name NOT LIKE 'search_index%' ORDER BY m.name`,
    )
    .all<{ name: string }>();
  return results.map((r) => r.name);
}

/** Everything one person owns, as text. */
async function everythingOf(userId: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const table of await personalTables()) {
    const { results } = await db
      .prepare(`SELECT * FROM ${table} WHERE user_id = ? ORDER BY rowid`)
      .bind(userId)
      .all();
    out[table] = JSON.stringify(results, (_key, value) =>
      value instanceof ArrayBuffer || ArrayBuffer.isView(value) ? "<bytes>" : value,
    );
  }
  const index = await db
    .prepare("SELECT title, body, kind, target_id FROM search_index WHERE user_id = ?")
    .bind(userId)
    .all();
  out.search_index = JSON.stringify(index.results);
  return out;
}

function pathFor(o: Operation, library: Library): string | null {
  if (!o.path.includes("{")) return o.path;
  const owned = OWNED.find(([prefix]) => o.path.startsWith(prefix));
  if (!owned) return null;
  return o.path.replace(/\{(\w+)\}/g, (_all, name: string) => {
    const kind = owned[1][name];
    if (!kind) throw new Error(`${o.path}: OWNED has no "${name}"`);
    return kind === "literal" ? "picture.png" : library[kind];
  });
}

describe("every library stays private", () => {
  let alice: { id: string; cookie: string };
  let bob: { id: string; cookie: string };
  let library: Library;
  const personal = CONTRACT.filter((o) => o.auth !== false && !o.admin);

  beforeAll(async () => {
    alice = await createUser("Alice");
    bob = await createUser("Bob");
    library = await seed(alice);
  });

  it("covers every route of the contract", () => {
    const uncovered: string[] = [];
    for (const o of personal) {
      if (o.path.includes("{") && !OWNED.some(([prefix]) => o.path.startsWith(prefix)))
        uncovered.push(`${o.id}: add ${o.path} to OWNED, and a thing of that kind to seed`);
      const sent = BODIES[o.id]?.(library);
      if (o.body && !sent) uncovered.push(`${o.id}: add a body to BODIES`);
      // A body the route would refuse as malformed never reaches the check on whose thing it is.
      if (sent && o.body && "safeParse" in o.body) {
        const parsed = o.body.safeParse(sent.body);
        if (!parsed.success)
          uncovered.push(
            `${o.id}: its body in BODIES is not valid: ${JSON.stringify(parsed.error.issues).slice(0, 300)}`,
          );
      }
    }
    expect(uncovered).toEqual([]);
    for (const id of [...Object.keys(BODIES), ...Object.keys(QUERIES)])
      expect(
        CONTRACT.some((o) => o.id === id),
        `${id} is not in the contract`,
      ).toBe(true);
  });

  it("Alice's library holds the canary everywhere, so the checks below can fail", async () => {
    const hers = await everythingOf(alice.id);
    const without = Object.entries(hers)
      .filter(([, rows]) => !rows.includes(CANARY))
      .map(([table]) => table);
    // Tables Alice has no row in are named here so that a new personal table is a choice.
    expect(without).toMatchSnapshot();
  });

  it("Bob reaches nothing of Alice's through any route", async () => {
    const before = await everythingOf(alice.id);
    const problems: string[] = [];
    const secrets = [CANARY, ...Object.values(library), alice.id];
    // With a push key, so the push routes get as far as looking for the device.
    const environment = { ...testEnv, VAPID_KEY: await newVapidKey() };
    for (const o of personal) {
      const path = pathFor(o, library);
      if (path === null) continue;
      const sent = BODIES[o.id]?.(library);
      const names = o.path.includes("{") || sent?.outcome === "not found";
      const response = await call(
        path + (QUERIES[o.id]?.(library) ?? ""),
        {
          method: o.method.toUpperCase(),
          cookie: bob.cookie,
          ...(sent && sent.body !== null ? { body: JSON.stringify(sent.body) } : {}),
        },
        environment,
      );
      const text = o.response === "events" ? "" : await response.text();
      await response.body?.cancel().catch(() => {});
      if (names && response.status !== 404)
        problems.push(
          `${o.id}: ${response.status} for Alice's thing, not 404: ${text.slice(0, 200)}`,
        );
      if (response.status === 403) problems.push(`${o.id}: 403 tells Bob the thing exists`);
      if (response.status >= 500)
        problems.push(`${o.id}: ${response.status} ${text.slice(0, 200)}`);
      for (const secret of secrets)
        if (text.includes(secret) && !(sent && JSON.stringify(sent.body).includes(secret)))
          problems.push(
            `${o.id}: the answer holds ${secret === CANARY ? "the canary" : "an id of Alice's"}`,
          );
    }
    await settleBackground();
    queued.length = 0;
    expect(problems).toEqual([]);

    expect(await everythingOf(alice.id), "nothing of Alice's changed").toEqual(before);
    await expectNothingOfAlice();
  });

  /** Bob's own library holds no id of Alice's, and the canary only where Bob typed it himself. */
  async function expectNothingOfAlice() {
    const his = await everythingOf(bob.id);
    const typed = new Set(["chat_messages", "idempotency_keys", "librarian_runs", "events"]);
    for (const [table, rows] of Object.entries(his)) {
      if (!typed.has(table))
        expect(rows.includes(CANARY), `Bob's ${table} holds the canary`).toBe(false);
      for (const id of [...Object.values(library), alice.id])
        expect(rows.includes(id), `Bob's ${table} holds an id of Alice's`).toBe(false);
    }
  }

  it("Bob cannot tie Alice's things to his own", async () => {
    const before = await everythingOf(alice.id);
    const send = (method: string, path: string, body: unknown) =>
      call(path, { method, cookie: bob.cookie, body: JSON.stringify(body) });
    queued.length = 0;
    const saved = await send("POST", "/items", {
      url: "https://example.com/bobs",
      html: PAGE.replaceAll(CANARY, "bobs"),
    });
    const { id: item } = (await saved.json()) as { id: string };
    await drainQueue();
    const made = await send("POST", "/collections", { name: "Bob's own" });
    const { id: collection } = (await made.json()) as { id: string };

    // Alice's item into Bob's Collection, and Bob's item into Alice's.
    expect(
      (await send("POST", `/collections/${collection}/items`, { itemId: library.item })).status,
    ).toBe(404);
    const set = await send("PUT", `/items/${item}/collections`, {
      collectionIds: [library.collection],
    });
    expect(set.status).toBe(404);
    // A note on Alice's item, highlight or page.
    for (const [targetType, targetId] of [
      ["item", library.item],
      ["highlight", library.highlight],
      ["page", library.page],
    ])
      expect(
        (await send("POST", "/notes", { targetType, targetId, body: "Bob's note" })).status,
        targetType,
      ).toBe(404);
    // Alice's source and its entries.
    const marked = await send("POST", "/entries/read", {
      source: library.source,
      before: Date.now() + 86_400_000,
    });
    expect(await marked.json()).toEqual({ marked: 0 });
    // Lists narrowed to Alice's things come back empty.
    for (const path of [
      `/items?collection=${library.collection}`,
      `/items?topic=${library.topic}`,
      `/entries?source=${library.source}`,
      `/search?q=${CANARY}`,
      `/search?q=keeping&collection=${library.collection}`,
      `/pages?q=${CANARY}`,
    ]) {
      const text = await (await call(path, { cookie: bob.cookie })).text();
      expect(text.includes(CANARY), path).toBe(false);
      expect(text.includes(library.item), path).toBe(false);
    }
    await settleBackground();
    queued.length = 0;
    expect(await everythingOf(alice.id), "nothing of Alice's changed").toEqual(before);
    await expectNothingOfAlice();
  });

  it("Bob is refused every admin route", async () => {
    for (const o of CONTRACT.filter((c) => c.admin)) {
      const response = await call(o.path.replace(/\{\w+\}/g, "x"), {
        method: o.method.toUpperCase(),
        cookie: bob.cookie,
        ...(o.body ? { body: "{}" } : {}),
      });
      expect(response.status, o.id).toBe(403);
    }
  });

  it("nobody signed out reaches a personal route", async () => {
    for (const o of [...personal, ...CONTRACT.filter((c) => c.admin)]) {
      const path = pathFor(o, library) ?? o.path.replace(/\{\w+\}/g, "x");
      const response = await call(path, {
        method: o.method.toUpperCase(),
        ...(o.body ? { body: "{}" } : {}),
      });
      expect(response.status, o.id).toBe(401);
    }
  });
});
