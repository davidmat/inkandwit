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
import { ExtensionSession, Me, SaveResponse } from "@library/schema";
import { CONTRACT, type Operation } from "@library/schema/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AssistantService } from "../src/assistant-service";
import { useLinkWeb } from "../src/link-check";
import type { PipelineMessage } from "../src/pipeline";
import { newVapidKey } from "../src/web-push";
import {
  call,
  createUser,
  drainQueue,
  passkeyChecked,
  queued,
  settleBackground,
  testEnv,
} from "./helpers";
import { addressOf, CANARY, everythingOf, type Library, PAGE, seed } from "./isolation-seed";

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
  ["/invites/{id}", { id: "invite" }],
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
  ["/membership/passkeys/{id}", { id: "passkey" }],
  ["/membership/extensions/{id}", { id: "extension" }],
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
    askDataRequest: () => ({ body: { kind: "access", words: "" } }),
    // Reads the links and keeps nothing: there is nothing of Alice's to point at.
    checkLinks: () => ({ body: { urls: ["https://example.com/bobs-own"] } }),
    // Reads a site and keeps nothing: there is nothing of Alice's to point at. That a feed she
    // follows is not called followed to Bob is in link-check.test.ts.
    discoverSources: () => ({
      body: { kind: "feed", settings: { address: "https://example.com/bobs-own" } },
    }),
    // Makes a feed of a public page, by a Worker that is never told who asked.
    makeSource: () => ({
      body: { kind: "feed", settings: { address: "https://example.com/bobs-own" } },
    }),
    upload: () => ({ body: null }),
    updateItem: () => ({ body: { doNotProcess: true } }),
    moveToShelf: () => ({ body: { shelf: "reference" } }),
    // Alice's page is not Bob's to share with the admin.
    reportItem: () => ({ body: { note: "Bob's words" } }),
    saveProgress: () => ({ body: { fraction: 0.5 } }),
    createHighlight: () => ({ body: { quote: "Paragraph 1", prefix: "", suffix: "" } }),
    createCapture: () => ({ body: { kind: "image", source: "https://example.com/picture.png" } }),
    requestBlockTranscript: () => ({ body: { src: `https://media.example/${CANARY}.mp3` } }),
    savePlace: () => ({
      body: { src: `https://media.example/${CANARY}.mp3`, at: 60, duration: 3600 },
    }),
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
    markCardsSeen: (a) => ({ body: { ids: [a.card] } }),
    actOnCard: () => ({ body: { action: "done" } }),
    sendChat: () => ({ body: { body: `What do I hold about ${CANARY}?` } }),
    updateMembership: () => ({ body: { notes: "Bob's notes" } }),
    // Alice's name closes no account from Bob's session: not hers, and not his.
    leaveMembership: () => ({ body: { name: "Alice" } }),
    // Alice's address is not Bob's to take, and he learns nothing by asking or by inviting it.
    changeEmail: (a) => ({ body: { email: addressOf(a) } }),
    sendInvite: (a) => ({ body: { email: addressOf(a) } }),
    // A challenge that is not Bob's own adds no passkey to anyone.
    addPasskey: () => ({ body: { challengeId: "not-bobs", response: {} } }),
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
  deleteItem: () => "?permanently=true",
  entryContent: () => "?fetch=false",
};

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

/**
 * Personal tables whose rows hold no words of their owner: sign-in and session records, an
 * address waiting to be confirmed or shown by Google, ties between two things, counters and the
 * pipeline's own bookkeeping. Every other personal table
 * must hold the canary for Alice, so a new table with text fails here until `seed` fills it.
 */
const NO_TEXT = [
  "assistant_sign_ins",
  "auth_challenges",
  "bench_sign_ins",
  "collection_items",
  "concept_page_highlights",
  "credentials",
  "email_confirmations",
  "extension_sign_ins",
  "idempotency_keys",
  "identities",
  "invites",
  "item_tags",
  "item_topics",
  "jobs",
  "member_storage",
  "page_citations",
  "page_links",
  "push_sends",
  "recall",
  "reembeds",
  "run_scores",
  "sessions",
  "sign_in_flows",
  "snapshots",
  "usage",
];

/**
 * What a response says. An event stream may never end, so it is read for a moment only: what it
 * sends first is what a reader who should not have it would be shown.
 */
async function textOf(response: Response): Promise<string> {
  if (!response.headers.get("Content-Type")?.includes("text/event-stream")) return response.text();
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  const until = Date.now() + 1000;
  let text = "";
  while (text.length < 65_536 && Date.now() < until) {
    const chunk = await Promise.race([
      reader.read(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), until - Date.now())),
    ]);
    if (!chunk || chunk.done) break;
    text += decoder.decode(chunk.value, { stream: true });
  }
  await reader.cancel().catch(() => {});
  return text;
}

describe("every library stays private", () => {
  let alice: { id: string; cookie: string };
  let bob: { id: string; cookie: string };
  let library: Library;
  const personal = CONTRACT.filter((o) => o.auth !== false && !o.admin);

  // The two routes that read a member's links find nothing there, and no test asks the network.
  afterAll(() => useLinkWeb(null));
  beforeAll(async () => {
    useLinkWeb(async () => new Response("not found", { status: 404 }));
    alice = await createUser("Alice");
    bob = await createUser("Bob");
    // Bob's passkey checked who he is a moment ago, so that no route refuses him for that.
    await passkeyChecked(bob.id);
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
    expect(without).toEqual(NO_TEXT);
  });

  /**
   * Every personal route, asked as Bob for Alice's things, through one of Bob's doors: what went
   * wrong, as a list. `door` is what makes a request his.
   */
  async function reach(
    door: RequestInit & { cookie?: string },
    /** Routes this door is refused at whoever asks, before anything is looked up. */
    shut: string[] = [],
  ): Promise<string[]> {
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
          ...door,
          ...(sent && sent.body !== null ? { body: JSON.stringify(sent.body) } : {}),
        },
        environment,
      );
      const text = await textOf(response);
      await response.body?.cancel().catch(() => {});
      if (shut.includes(o.id)) {
        if (response.status !== 403)
          problems.push(`${o.id}: ${response.status} through a door that is shut there, not 403`);
      } else {
        if (names && response.status !== 404)
          problems.push(
            `${o.id}: ${response.status} for Alice's thing, not 404: ${text.slice(0, 200)}`,
          );
        if (response.status === 403) problems.push(`${o.id}: 403 tells Bob the thing exists`);
      }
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
    return problems;
  }

  it("Bob reaches nothing of Alice's through any route", async () => {
    const before = await everythingOf(alice.id);
    expect(await reach({ cookie: bob.cookie })).toEqual([]);
    expect(await everythingOf(alice.id), "nothing of Alice's changed").toEqual(before);
    await expectNothingOfAlice();
  });

  /**
   * What only the web app's own session may do (`webSession` in index.ts): change the account's
   * address or its ways to sign in, close it, send an invitation, download the whole library, or
   * see and end its extensions' sessions. The extension's session is
   * answered 403 there before anything is looked up, for its own account too, so that answer says
   * nothing about anyone's things.
   */
  const WEB_APP_ONLY = [
    "leaveMembership",
    "changeEmail",
    "newPasskeyOptions",
    "addPasskey",
    "removePasskey",
    "removeGoogle",
    "sendInvite",
    "exportPlan",
    "exportArchive",
    "askDataRequest",
    "extensionConnections",
    "disconnectExtension",
  ];

  // Criterion 20: a second member's extension reaches only their own library. The extension has
  // a door of its own, a session it is handed at its Connect page and sends as a bearer token
  // from its own origin (decision 507), so every route is tried through that door too. By a
  // member who has done nothing yet: what Bob typed in the walk above is in his own answers.
  it("another member's extension reaches nothing of Alice's through any route", async () => {
    const carol = await createUser("Carol");
    const extension = testEnv.EXTENSION_ORIGINS.split(",")[0] as string;
    const page = await call(
      `/extension-sign-in?extension=${extension.replace("chrome-extension://", "")}`,
      { cookie: carol.cookie, redirect: "manual" },
    );
    const code = (await page.text()).match(/"code":"([^"]+)"/)?.[1];
    expect(code, "the hand-off page holds a code").toBeTruthy();
    const session = await call("/extension/sessions", {
      method: "POST",
      headers: { Origin: extension },
      body: JSON.stringify({ code }),
    });
    expect(session.status).toBe(201);
    const { token } = ExtensionSession.parse(await session.json());
    const door = { headers: { Origin: extension, Authorization: `Bearer ${token}` } };
    // The door is Carol's: it answers with her account, and what it saves lands in her library.
    expect(Me.parse(await (await call("/me", door)).json()).id).toBe(carol.id);

    const before = await everythingOf(alice.id);
    expect(await reach(door, WEB_APP_ONLY)).toEqual([]);
    expect(await everythingOf(alice.id), "nothing of Alice's changed").toEqual(before);
    await expectNothingOfAlice(carol.id);

    const saved = await call("/items", {
      method: "POST",
      ...door,
      body: JSON.stringify({ url: "https://example.com/bobs-extension-saved-this" }),
    });
    expect(saved.status).toBe(202);
    const { id } = SaveResponse.parse(await saved.json());
    expect((await call(`/items/${id}`, { cookie: carol.cookie })).status).toBe(200);
    expect((await call(`/items/${id}`, { cookie: alice.cookie })).status).toBe(404);
    await settleBackground();
    queued.length = 0;
  });

  /** Bob's own library holds no id of Alice's, and the canary only where Bob typed it himself. */
  async function expectNothingOfAlice(who = bob.id) {
    const his = await everythingOf(who);
    const typed = new Set(["chat_messages", "idempotency_keys", "librarian_runs", "events"]);
    for (const [table, all] of Object.entries(his)) {
      if (!typed.has(table))
        expect(all.includes(CANARY), `Bob's ${table} holds the canary`).toBe(false);
      // Her address where Bob typed it is his own request to use it, which waits for a link that
      // nobody holds: asking tells him nothing about whose it is (account-email.test.ts). Her
      // address is made from an id of hers, so it is taken out before the ids are looked for.
      const rows = table === "email_confirmations" ? all.replaceAll(addressOf(library), "") : all;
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

  /**
   * A queue message carries the person and the thing by id. One that names Alice's thing under
   * Bob's account does nothing. A new stage does not compile until it has a message here.
   */
  const MESSAGES: {
    [Stage in PipelineMessage["stage"]]: (bobId: string, a: Library) => PipelineMessage[];
  } = {
    snapshot: (userId, a) => [{ stage: "snapshot", userId, itemId: a.item }],
    extract: (userId, a) => [{ stage: "extract", userId, itemId: a.item }],
    transcribe: (userId, a) => [{ stage: "transcribe", userId, itemId: a.item }],
    enrich: (userId, a) => [{ stage: "enrich", userId, itemId: a.item }],
    visual: (userId, a) => [{ stage: "visual", userId, itemId: a.item, requested: true }],
    media: (userId, a) => [
      {
        stage: "media",
        userId,
        itemId: a.item,
        src: `https://media.example/${CANARY}.mp3`,
        requested: true,
      },
    ],
    connect: (userId, a) => [
      { stage: "connect", userId, itemId: a.item, highlightId: a.highlight },
    ],
    index: (userId, a) => [{ stage: "index", userId, noteId: a.note }],
    ground: (userId, a) => [{ stage: "ground", userId, pitchId: a.pitch, check: 1 }],
    check: (userId, a) => [{ stage: "check", userId, sourceId: a.source }],
    // Names no thing: it goes through the library of the person it names.
    reembed: () => [],
  };

  it("a queue message cannot work on Alice's things under Bob's account", async () => {
    const before = await everythingOf(alice.id);
    for (const [stage, messages] of Object.entries(MESSAGES)) {
      queued.length = 0;
      queued.push(...messages(bob.id, library));
      // Whatever the stage answers (done, or try again later), it changes nothing of Alice's.
      await drainQueue().catch((error) => {
        throw new Error(`${stage}: ${error}`);
      });
      queued.length = 0;
      expect(await everythingOf(alice.id), stage).toEqual(before);
    }
    await settleBackground();
    await expectNothingOfAlice();
  });

  it("Bob replaying Alice's Idempotency-Key gets his own answer", async () => {
    const send = (cookie: string, userId: string) =>
      call("/collections", {
        method: "POST",
        cookie,
        headers: { "Idempotency-Key": "isolation-shared-key", "Library-User": userId },
        body: JSON.stringify({ name: "Same words" }),
      });
    const hers = (await (await send(alice.cookie, alice.id)).json()) as { id: string };
    const his = (await (await send(bob.cookie, bob.id)).json()) as { id: string };
    expect(his.id).not.toBe(hers.id);
    const list = await (await call("/collections", { cookie: bob.cookie })).text();
    expect(list).toContain(his.id);
    expect(list).not.toContain(hers.id);
  });

  /**
   * The MCP connector reaches the library only through `AssistantService`. Every method is called
   * as Bob with Alice's ids. A method added to the service needs a line here.
   */
  describe("through the connector", () => {
    const service = new AssistantService(
      { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext,
      testEnv,
    );
    type Call = (
      bob: { userId: string; clientId: string; clientName: string },
      a: Library,
    ) => Promise<unknown>;
    /** `refused`: the call names a thing of Alice's and must come back as a refusal. */
    const CALLS: Record<string, { call: Call; refused?: boolean }> = {
      search: { call: (b) => service.search(b.userId, { query: CANARY }) },
      readItem: { call: (b, a) => service.readItem(b.userId, { itemId: a.item }), refused: true },
      readHighlights: {
        call: (b, a) => service.readHighlights(b.userId, { itemId: a.item }),
        refused: true,
      },
      listCollections: { call: (b) => service.listCollections(b.userId) },
      save: { call: (b) => service.save(b, { url: "https://example.com/bobs-connector" }) },
      tag: { call: (b, a) => service.tag(b, { itemId: a.item, tags: ["bob"] }), refused: true },
      highlight: {
        call: (b, a) => service.highlight(b, { itemId: a.item, quote: "Paragraph 1" }),
        refused: true,
      },
      annotate: {
        call: (b, a) => service.annotate(b, { target: "highlight", id: a.highlight, note: "Bob" }),
        refused: true,
      },
      addToCollection: {
        call: (b, a) => service.addToCollection(b, { itemId: a.item, collection: "Bob's" }),
        refused: true,
      },
      readPage: { call: (b, a) => service.readPage(b.userId, { pageId: a.page }), refused: true },
      listPages: { call: (b) => service.listPages(b.userId, {}) },
      readIndex: { call: (b) => service.readIndex(b.userId) },
      commentOnPage: {
        call: (b, a) =>
          service.commentOnPage(b, { pageId: a.page, kind: "question", body: "Bob asks" }),
        refused: true,
      },
      listAcquisitions: { call: (b) => service.listAcquisitions(b.userId) },
      acceptAcquisition: {
        call: (b, a) => service.acceptAcquisition(b, { acquisitionId: a.acquisition }),
        refused: true,
      },
      listCards: { call: (b) => service.listCards(b.userId, {}) },
      listSources: { call: (b) => service.listSources(b.userId) },
      listEntries: {
        call: (b, a) => service.listEntries(b.userId, { sourceId: a.source }),
      },
      subscribe: {
        call: (b) =>
          service.subscribe(b, { kind: "rss", settings: { address: "https://example.com/b.xml" } }),
      },
      saveEntry: { call: (b, a) => service.saveEntry(b, { entryId: a.entry }), refused: true },
    };
    /** Not about a library: the sign-in hand-off, tested in assistant-service.test.ts. */
    const NOT_LIBRARY = ["constructor", "signIn", "userActive", "userGone", "fetch", "actions"];
    /** Asked of the Librarian, whose tools are tried in librarian-isolation.test.ts. */
    const LIBRARIAN = ["ask"];

    it("covers every method of the service", () => {
      const methods = Object.getOwnPropertyNames(AssistantService.prototype).filter(
        (name) => !NOT_LIBRARY.includes(name) && !LIBRARIAN.includes(name),
      );
      expect(methods.sort()).toEqual(Object.keys(CALLS).sort());
    });

    it("Bob's assistant reaches nothing of Alice's", async () => {
      const before = await everythingOf(alice.id);
      const caller = { userId: bob.id, clientId: "https://claude.ai/client", clientName: "Claude" };
      const secrets = [CANARY, ...Object.values(library), alice.id];
      const problems: string[] = [];
      for (const [name, { call: run, refused }] of Object.entries(CALLS)) {
        const answer = JSON.stringify(await run(caller, library));
        if (refused && !answer.startsWith('{"error"'))
          problems.push(`${name}: no refusal for Alice's thing: ${answer.slice(0, 200)}`);
        for (const secret of secrets)
          if (answer.includes(secret)) problems.push(`${name}: the answer holds ${secret}`);
      }
      await settleBackground();
      queued.length = 0;
      expect(problems).toEqual([]);
      expect(await everythingOf(alice.id), "nothing of Alice's changed").toEqual(before);
      await expectNothingOfAlice();
    });
  });
});
