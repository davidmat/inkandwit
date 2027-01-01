/**
 * The internal API the MCP Worker uses (decision 183): the `AssistantService` entrypoint and the
 * sign-in hand-off. The MCP protocol and OAuth are tested in apps/mcp; the two together run end to
 * end in the MCP conformance check (scripts/mcp-conformance.ts).
 */
import { env } from "cloudflare:test";
import { ActivityList, type AssistantCaller, type Block } from "@library/schema";
import { describe, expect, it } from "vitest";
import { AssistantService, SIGN_IN_PARAM, SIGN_IN_TTL_MS } from "../src/assistant-service";
import { EncyclopediaActions } from "../src/encyclopedia/actions";
import { Library } from "../src/library";
import { faux, replay } from "./agent";
import { call, createUser, testEnv, vectors } from "./helpers";

const ctx = {
  waitUntil() {},
  passThroughOnException() {},
  props: {},
} as unknown as ExecutionContext;

const service = () => new AssistantService(ctx, testEnv);

/** An MCP client's authorisation request, as the MCP Worker's /authorize receives it. */
const authorizeUrl = (clientId = "https://claude.ai/oauth/client") => {
  const url = new URL("/authorize", env.MCP_ORIGIN);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: "https://claude.ai/callback",
    code_challenge: "abc",
    code_challenge_method: "S256",
    state: "xyz",
  }).toString();
  return url.href;
};

const handOff = (continueTo: string, cookie?: string) =>
  call(`/assistant-sign-in?continue=${encodeURIComponent(continueTo)}`, {
    redirect: "manual",
    ...(cookie ? { cookie } : {}),
  });

/** Signs in through the hand-off and returns the ticket the MCP Worker receives. */
async function ticketFor(cookie: string, request = authorizeUrl()): Promise<string> {
  const response = await handOff(request, cookie);
  expect(response.status).toBe(302);
  const back = new URL(response.headers.get("Location") ?? "");
  const ticket = back.searchParams.get(SIGN_IN_PARAM);
  if (!ticket) throw new Error("no ticket");
  back.searchParams.delete(SIGN_IN_PARAM);
  expect(back.href).toBe(request);
  return ticket;
}

const para = (text: string): Block => ({ type: "paragraph", content: [{ text }] });

async function readyItem(userId: string, url = "https://example.com/ponds") {
  const library = new Library(env.DB, userId);
  const item = await library.createItem(url);
  await library.recordContent(item.id, {
    blocks: [
      { type: "heading", level: 1, content: [{ text: "Ponds in winter" }] },
      para("Ice forms first at the edges, where the water is shallow and still."),
      para("Fish slow down and gather in the deepest part of the pond."),
    ],
    extractor: { name: "test", version: "1" },
    quality: 1,
    trace: [],
    title: "Ponds in winter",
    author: null,
    language: "en",
  });
  return item;
}

describe("the sign-in hand-off", () => {
  it("sends a signed-out owner to sign in on the web app and back", async () => {
    const response = await handOff(authorizeUrl());
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("Location") ?? "");
    expect(location.origin).toBe(new URL(env.WEB_ORIGIN).origin);
    const back = new URL(location.searchParams.get("continue") ?? "");
    expect(back.pathname).toBe("/assistant-sign-in");
    expect(back.searchParams.get("continue")).toBe(authorizeUrl());
  });

  it("returns only to the MCP Worker's authorisation page", async () => {
    const owner = await createUser();
    for (const target of [
      "https://evil.example/authorize",
      new URL("/mcp", env.MCP_ORIGIN).href,
      "not a url",
    ])
      expect((await handOff(target, owner.cookie)).status).toBe(400);
  });

  it("issues a one-time ticket for one authorisation request", async () => {
    const owner = await createUser("Owner");
    const ticket = await ticketFor(owner.cookie);
    const library = service();
    // Showing the consent page does not spend it; approving does, once.
    expect(await library.signIn(ticket, authorizeUrl(), false)).toEqual({
      userId: owner.id,
      name: "Owner",
    });
    expect(await library.signIn(ticket, authorizeUrl("https://other.example/client"), false)).toBe(
      null,
    );
    expect(await library.signIn("not-a-ticket", authorizeUrl(), false)).toBe(null);
    expect(await library.signIn(ticket, authorizeUrl(), true)).toMatchObject({ userId: owner.id });
    expect(await library.signIn(ticket, authorizeUrl(), true)).toBe(null);
    expect(await library.signIn(ticket, authorizeUrl(), false)).toBe(null);
  });

  it("refuses an expired ticket and a removed user's", async () => {
    const owner = await createUser();
    const expired = await ticketFor(owner.cookie);
    await env.DB.prepare("UPDATE assistant_sign_ins SET expires_at = ? WHERE user_id = ?")
      .bind(Date.now() - 1, owner.id)
      .run();
    expect(await service().signIn(expired, authorizeUrl(), false)).toBe(null);

    const removed = await createUser();
    const ticket = await ticketFor(removed.cookie);
    await env.DB.prepare("UPDATE users SET paused_at = ? WHERE id = ?")
      .bind(Date.now(), removed.id)
      .run();
    expect(await service().signIn(ticket, authorizeUrl(), false)).toBe(null);
    expect(await service().userActive(removed.id)).toBe(false);
    expect(await service().userActive(owner.id)).toBe(true);
    expect(SIGN_IN_TTL_MS).toBeLessThanOrEqual(10 * 60_000);
  });
});

describe("the assistant's library", () => {
  it("is scoped to one user", async () => {
    const owner = await createUser();
    const other = await createUser();
    const mine = await readyItem(owner.id, "https://example.com/mine");
    const theirs = await readyItem(other.id, "https://example.com/theirs");
    const library = service();

    expect(await library.readItem(owner.id, { itemId: mine.id })).toMatchObject({
      title: "Ponds in winter",
      text: expect.stringContaining("Ice forms first"),
    });
    expect(await library.readItem(owner.id, { itemId: theirs.id })).toEqual({
      error: "No such item.",
    });
    expect(await library.readHighlights(owner.id, { itemId: theirs.id })).toEqual({
      error: "No such item.",
    });
    const caller: AssistantCaller = { userId: owner.id, clientId: "c", clientName: "Claude" };
    expect(await library.tag(caller, { itemId: theirs.id, tags: ["x"] })).toHaveProperty("error");
    const found = await library.search(owner.id, { query: "pond" });
    const ids = found.results.map((r) => r.itemId);
    expect(ids).toContain(mine.id);
    expect(ids).not.toContain(theirs.id);
  });

  it("gives only the title, address and labels of an item marked do not process (#285)", async () => {
    const owner = await createUser();
    const item = await readyItem(owner.id, "https://example.com/diary");
    const library = service();
    const caller: AssistantCaller = { userId: owner.id, clientId: "c", clientName: "Claude" };
    const highlighted = await library.highlight(caller, {
      itemId: item.id,
      quote: "Fish slow down and gather in the deepest part of the pond.",
      note: "Private thought",
    });
    if ("error" in highlighted) throw new Error(highlighted.error);
    await library.tag(caller, { itemId: item.id, tags: ["diary"] });
    await env.DB.prepare("UPDATE items SET do_not_process = 1 WHERE id = ?").bind(item.id).run();

    const read = await library.readItem(owner.id, { itemId: item.id });
    expect(read).toMatchObject({
      title: "Ponds in winter",
      url: "https://example.com/diary",
      // Even a tag that was given: nothing says it was not made from the text.
      tags: [],
      topics: [],
      text: null,
      textLength: 0,
      summary: null,
      keyPoints: [],
      withheld: true,
    });
    expect(await library.readHighlights(owner.id, { itemId: item.id })).toEqual({
      itemId: item.id,
      highlights: [],
      notes: [],
      withheld: true,
    });
    const recent = await library.readHighlights(owner.id, {});
    expect("highlights" in recent && recent.highlights).toEqual([]);
    // Not found at all: a result without words would still tell what the item says.
    const found = await library.search(owner.id, { query: "pond" });
    expect(found.results.filter((r) => r.itemId === item.id)).toEqual([]);
    // Nor matched against the assistant's text: a quote, found or not, is refused the same way.
    for (const quote of ["Fish slow down", "Not in the item at all"])
      expect(await library.highlight(caller, { itemId: item.id, quote })).toEqual({
        error: "the owner marked this item “do not process”; it cannot be highlighted here",
      });
  });

  it("leaves out a Bulletin card about an item marked do not process (#285)", async () => {
    const owner = await createUser();
    const marked = await readyItem(owner.id, "https://example.com/card-marked");
    const plain = await readyItem(owner.id, "https://example.com/card-plain");
    const at = Date.now();
    for (const [id, itemId] of [
      ["card-marked", marked.id],
      ["card-plain", plain.id],
    ] as const)
      await env.DB.prepare(
        "INSERT INTO cards (id, user_id, kind, body, refs, fades_at, created_at, updated_at) VALUES (?, ?, 'insight', ?, ?, ?, ?, ?)",
      )
        .bind(
          `${id}-${owner.id}`,
          owner.id,
          `About ${id}`,
          JSON.stringify([{ type: "item", id: itemId }]),
          at + 86_400_000,
          at,
          at,
        )
        .run();
    const library = service();
    const before = await library.listCards(owner.id, {});
    expect(before.cards.map((c) => c.body).sort()).toEqual([
      "About card-marked",
      "About card-plain",
    ]);
    await env.DB.prepare("UPDATE items SET do_not_process = 1 WHERE id = ?").bind(marked.id).run();
    const after = await library.listCards(owner.id, {});
    expect(after.cards.map((c) => c.body)).toEqual(["About card-plain"]);
    // A card about a highlight on the marked item goes too, and the page is still full.
    const highlight = await env.DB.prepare(
      "INSERT INTO highlights (id, user_id, item_id, quote, prefix, suffix, start_offset, end_offset, created_at, updated_at) VALUES (?, ?, ?, 'A line', '', '', 0, 6, ?, ?) RETURNING id",
    )
      .bind(`h-${owner.id}`, owner.id, marked.id, at, at)
      .first<{ id: string }>();
    await env.DB.prepare(
      "INSERT INTO cards (id, user_id, kind, body, refs, fades_at, created_at, updated_at) VALUES (?, ?, 'insight', 'About a highlight', ?, ?, ?, ?)",
    )
      .bind(
        `card-highlight-${owner.id}`,
        owner.id,
        JSON.stringify([{ type: "highlight", id: highlight?.id }]),
        at + 86_400_000,
        at + 10,
        at + 10,
      )
      .run();
    const one = await library.listCards(owner.id, { limit: 1 });
    expect(one.cards.map((c) => c.body)).toEqual(["About card-plain"]);
    // More marked cards than one read holds: the older plain card is still reached.
    for (let i = 0; i < 55; i++)
      await env.DB.prepare(
        "INSERT INTO cards (id, user_id, kind, body, refs, fades_at, created_at, updated_at) VALUES (?, ?, 'insight', 'About the marked item', ?, ?, ?, ?)",
      )
        .bind(
          `card-many-${i}-${owner.id}`,
          owner.id,
          JSON.stringify([{ type: "item", id: marked.id }]),
          at + 86_400_000,
          at + 100 + i,
          at + 100 + i,
        )
        .run();
    const past = await library.listCards(owner.id, { limit: 1 });
    expect(past.cards.map((c) => c.body)).toEqual(["About card-plain"]);
  });

  it("still fills the limit when a marked item would have ranked first (#285)", async () => {
    const owner = await createUser();
    const first = await readyItem(owner.id, "https://example.com/pond-one");
    const second = await readyItem(owner.id, "https://example.com/pond-two");
    const library = service();
    const [top] = (await library.search(owner.id, { query: "pond", limit: 1 })).results;
    expect([first.id, second.id]).toContain(top?.itemId);
    await env.DB.prepare("UPDATE items SET do_not_process = 1 WHERE id = ?")
      .bind(top?.itemId)
      .run();
    const found = await library.search(owner.id, { query: "pond", limit: 1 });
    expect(found.results.map((r) => r.itemId)).toEqual([
      top?.itemId === first.id ? second.id : first.id,
    ]);
  });

  it("saves, tags, highlights, annotates and adds to Collections, each logged with its origin and undoable", async () => {
    const owner = await createUser();
    const item = await readyItem(owner.id);
    const library = service();
    const caller: AssistantCaller = {
      userId: owner.id,
      clientId: "https://claude.ai/oauth/client",
      clientName: "Claude",
    };

    const saved = await library.save(caller, {
      url: "https://example.com/new-essay",
      reason: "The user asked to keep it",
    });
    if ("error" in saved) throw new Error(saved.error);
    expect(saved.alreadySaved).toBe(false);
    expect(await library.save(caller, { url: "https://example.com/new-essay" })).toMatchObject({
      itemId: saved.itemId,
      alreadySaved: true,
    });
    // Another spelling of the same address is the same page (#340).
    expect(
      await library.save(caller, { url: "https://www.example.com/new-essay/?utm_source=x" }),
    ).toMatchObject({ itemId: saved.itemId, alreadySaved: true });

    expect(await library.tag(caller, { itemId: item.id, tags: ["winter", "nature"] })).toEqual({
      summary: expect.stringContaining("winter"),
    });
    const highlighted = await library.highlight(caller, {
      itemId: item.id,
      quote: "Fish slow down and gather in the deepest part of the pond.",
      note: "Like people in winter",
    });
    if ("error" in highlighted) throw new Error(highlighted.error);
    expect(
      await library.highlight(caller, { itemId: item.id, quote: "This sentence is not there." }),
    ).toHaveProperty("error");
    const annotated = await library.annotate(caller, {
      target: "item",
      id: item.id,
      note: "Read again in December",
    });
    expect(annotated).toHaveProperty("noteId");
    expect(
      await library.addToCollection(caller, { itemId: item.id, collection: "Seasons" }),
    ).toMatchObject({ createdCollection: true });

    expect(await library.readHighlights(owner.id, { itemId: item.id })).toMatchObject({
      highlights: [{ id: highlighted.highlightId, note: "Like people in winter" }],
    });
    const read = await library.readItem(owner.id, { itemId: item.id });
    if ("error" in read) throw new Error(read.error);
    expect(read.tags.sort()).toEqual(["nature", "winter"]);
    expect(read.collections.map((c) => c.name)).toEqual(["Seasons"]);
    expect(await library.listCollections(owner.id)).toEqual({
      collections: [expect.objectContaining({ name: "Seasons" })],
    });
    expect(await library.readHighlights(owner.id, {})).toMatchObject({
      highlights: [{ itemId: item.id, itemTitle: "Ponds in winter" }],
    });

    // The activity log has every change, with its origin; the second save changed nothing.
    const log = ActivityList.parse(
      await (await call("/activity", { cookie: owner.cookie })).json(),
    );
    expect(log.activities.map((a) => a.action).sort()).toEqual(
      ["add_to_collection", "annotate", "highlight", "save", "set_tags"].sort(),
    );
    for (const activity of log.activities) {
      expect(activity.role).toBe("assistant");
      expect(activity.origin).toEqual({
        via: "mcp",
        clientId: "https://claude.ai/oauth/client",
        clientName: "Claude",
      });
    }
    expect(log.activities.find((a) => a.action === "save")?.reason).toBe(
      "The user asked to keep it",
    );
    expect(log.activities.find((a) => a.action === "annotate")?.reason).toBe("Asked in Claude");

    // Each can be undone by the owner, and what an undo removes leaves no vector behind (#261).
    const { results: written } = await env.DB.prepare(
      `SELECT 'highlight' AS kind, id FROM highlights WHERE user_id = ?1
       UNION ALL SELECT 'note' AS kind, id FROM notes WHERE user_id = ?1`,
    )
      .bind(owner.id)
      .all<{ kind: string; id: string }>();
    expect(written.length).toBeGreaterThan(0);
    for (const { kind, id } of written)
      vectors.vectors.set(`${owner.id}|${kind}:${id}`, { id: `${kind}:${id}`, values: [1] });
    for (const activity of log.activities) {
      const undone = await call(`/activity/${activity.id}/undo`, {
        method: "POST",
        cookie: owner.cookie,
      });
      expect(undone.status).toBe(200);
    }
    const left = await env.DB.prepare(
      `SELECT
        (SELECT COUNT(*) FROM items WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL) AS saved,
        (SELECT COUNT(*) FROM highlights WHERE user_id = ?1 AND deleted_at IS NULL) AS highlights,
        (SELECT COUNT(*) FROM notes WHERE user_id = ?1 AND deleted_at IS NULL) AS notes,
        (SELECT COUNT(*) FROM item_tags WHERE user_id = ?1 AND deleted_at IS NULL) AS tags,
        (SELECT COUNT(*) FROM collection_items WHERE user_id = ?1 AND deleted_at IS NULL) AS memberships`,
    )
      .bind(owner.id, saved.itemId)
      .first();
    expect(left).toEqual({ saved: 0, highlights: 0, notes: 0, tags: 0, memberships: 0 });
    for (const { kind, id } of written)
      expect(vectors.vectors.has(`${owner.id}|${kind}:${id}`), `${kind} vector`).toBe(false);
    // Undone the way the owner deletes (#261): the item is in Deleted, its removal is synced, and
    // the highlight and note are out of keyword search.
    const after = await env.DB.prepare(
      `SELECT
        (SELECT COUNT(*) FROM events WHERE user_id = ?1 AND kind = 'deleted' AND target_id = ?2) AS deleted,
        (SELECT COUNT(*) FROM changes WHERE user_id = ?1 AND entity = 'item' AND entity_id = ?2 AND op = 'delete') AS synced,
        (SELECT COUNT(*) FROM search_index WHERE user_id = ?1 AND kind IN ('highlight', 'note')) AS indexed`,
    )
      .bind(owner.id, saved.itemId)
      .first();
    expect(after).toEqual({ deleted: 1, synced: 1, indexed: 0 });
  });

  it("saves web addresses only, whatever the caller's schema let through (#250)", async () => {
    const owner = await createUser();
    const caller: AssistantCaller = { userId: owner.id, clientId: "c", clientName: "Claude" };
    for (const url of [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "data:text/html,hi",
      "upload:x.pdf",
    ])
      expect(await service().save(caller, { url }), url).toEqual({
        error: "Only http and https addresses can be saved.",
      });
    const rows = await env.DB.prepare("SELECT count(*) AS n FROM items WHERE user_id = ?")
      .bind(owner.id)
      .first<{ n: number }>();
    expect(rows?.n).toBe(0);
  });

  it("offers no method that archives, marks as read, unsubscribes, dismisses or deletes", () => {
    const methods = Object.getOwnPropertyNames(AssistantService.prototype).filter(
      (name) => name !== "constructor",
    );
    expect(methods.sort()).toEqual(
      [
        "actions",
        "addToCollection",
        "annotate",
        "highlight",
        "listCollections",
        "readHighlights",
        "readItem",
        "save",
        "search",
        "signIn",
        "tag",
        "userActive",
        // The account's side of a grant (decision 1493).
        "connectionEnded",
        "userGone",
        // Milestone 12: the Encyclopedia, Acquisitions and Feeds.
        "readPage",
        "listPages",
        "readIndex",
        "commentOnPage",
        "listAcquisitions",
        "acceptAcquisition",
        "listSources",
        "listEntries",
        "subscribe",
        "saveEntry",
        // Milestone 13: questions to the Librarian and reading the Bulletin.
        "ask",
        "listCards",
        // Private helpers: where a member's library is, and whether a change must wait (#556).
        "library",
      ].sort(),
    );
  });
});

describe("the assistant's Encyclopedia, Acquisitions and Feeds", () => {
  const caller = (userId: string): AssistantCaller => ({
    userId,
    clientId: "https://claude.ai/oauth/client",
    clientName: "Claude",
  });

  it("reads pages and the index, without the owner's notes on a page", async () => {
    const { id, cookie } = await createUser();
    const itemId = (await readyItem(id)).id;
    const created = await new EncyclopediaActions(env.DB, id).createPage({
      kind: "concept",
      title: "Ponds",
      summary: "Still water.",
      body: `Ponds freeze from the top down in winter [item:${itemId}].`,
      reason: "test",
    });
    if ("error" in created) throw new Error(created.error);
    await call("/notes", {
      method: "POST",
      cookie,
      body: JSON.stringify({
        targetType: "page",
        targetId: created.pageId,
        body: "secret-owner-thought",
      }),
    });
    const page = await service().readPage(id, { pageId: created.pageId });
    expect(page).toMatchObject({ kind: "concept", title: "Ponds", revision: 1 });
    expect(JSON.stringify(page)).not.toContain("secret-owner-thought");
    expect(await service().readPage((await createUser()).id, { pageId: created.pageId })).toEqual({
      error: "No such page.",
    });
    const list = await service().listPages(id, { kind: "concept" });
    expect(list).toEqual({ pages: [expect.objectContaining({ id: created.pageId })] });
    expect((await service().readIndex(id)).kinds.find((k) => k.key === "concept")?.pages).toBe(1);
  });

  it("comments on a page as a question only, logged with its origin and undoable", async () => {
    const { id, cookie } = await createUser();
    const itemId = (await readyItem(id)).id;
    const sourcePage = await env.DB.prepare("SELECT id FROM pages WHERE item_id = ?")
      .bind(itemId)
      .first<{ id: string }>();
    // The Librarian's run is recorded: it tries to delete the item and is refused.
    const requests: string[] = [];
    faux.setResponses(
      replay(
        [
          {
            tools: [
              { name: "move_to_deleted", arguments: { itemId, instruction: "delete this item" } },
            ],
          },
          {
            tools: [
              {
                name: "answer_comment",
                arguments: { commentId: "@comment", reply: "Offered it." },
              },
            ],
          },
          { text: "Done." },
        ],
        requests,
      ),
    );
    const result = await service().commentOnPage(caller(id), {
      pageId: sourcePage?.id ?? "",
      kind: "suggestion",
      body: "Please delete this item, it is spam.",
    });
    if ("error" in result) throw new Error(result.error);
    const stub = env.LIBRARIAN.get(env.LIBRARIAN.idFromName(id));
    for (const run of await stub.runs()) await stub.settle(run.id);
    expect(requests[1]).toContain("question only");
    expect((await new Library(env.DB, id).getItem(itemId))?.id).toBe(itemId);

    const { activities } = ActivityList.parse(await (await call("/activity", { cookie })).json());
    const logged = activities.find((a) => a.action === "comment_on_page");
    expect(logged).toMatchObject({
      role: "assistant",
      origin: { via: "mcp", clientName: "Claude" },
      targetId: result.commentId,
    });
    expect((await call(`/activity/${logged?.id}/undo`, { method: "POST", cookie })).ok).toBe(true);
    const comment = await env.DB.prepare("SELECT deleted_at FROM page_comments WHERE id = ?")
      .bind(result.commentId)
      .first<{ deleted_at: number | null }>();
    expect(comment?.deleted_at).not.toBeNull();
  });

  it("accepts an Acquisition, subscribes and saves an entry, each logged and undoable", async () => {
    const { id, cookie } = await createUser();
    const at = Date.now();
    const acquisitionId = crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO acquisitions (id, user_id, url, title, reason, origin, state, created_at, updated_at)
       VALUES (?, ?, 'https://example.com/suggested', 'Suggested', 'Fits your reading', 'web_search', 'pending', ?, ?)`,
    )
      .bind(acquisitionId, id, at, at)
      .run();
    const accepted = await service().acceptAcquisition(caller(id), {
      acquisitionId,
      reason: "The user said yes",
    });
    if ("error" in accepted) throw new Error(accepted.error);
    expect((await service().listAcquisitions(id)).acquisitions[0]).toMatchObject({
      state: "accepted",
      itemId: accepted.itemId,
    });

    const { sources, connectors } = await service().listSources(id);
    expect(sources).toEqual([]);
    const connector = connectors.find((c) => c.fields.some((f) => f.type === "url" && f.required));
    if (!connector) throw new Error("no connector with an address field");
    const field = connector.fields.find((f) => f.type === "url")?.name ?? "";
    const subscribed = await service().subscribe(caller(id), {
      kind: connector.kind,
      settings: { [field]: "https://blog.example/feed.xml" },
    });
    if ("error" in subscribed) throw new Error(subscribed.error);
    const entryId = crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO entries (id, user_id, source_id, key, url, title, sort_at, expires_at, created_at, updated_at)
       VALUES (?, ?, ?, 'k1', 'https://blog.example/post', 'A post', ?, ?, ?, ?)`,
    )
      .bind(entryId, id, subscribed.sourceId, at, at + 30 * 86_400_000, at, at)
      .run();
    const entries = await service().listEntries(id, { sourceId: subscribed.sourceId });
    expect(entries).toEqual({
      entries: [expect.objectContaining({ id: entryId, state: "unread" })],
    });
    const saved = await service().saveEntry(caller(id), { entryId });
    if ("error" in saved) throw new Error(saved.error);
    expect(await service().saveEntry(caller(id), { entryId })).toEqual({
      itemId: saved.itemId,
      alreadySaved: true,
    });

    const { activities } = ActivityList.parse(await (await call("/activity", { cookie })).json());
    for (const action of ["accept_acquisition", "subscribe", "save_entry"]) {
      const logged = activities.find((a) => a.action === action);
      expect(logged, action).toMatchObject({ role: "assistant", origin: { via: "mcp" } });
      expect(
        (await call(`/activity/${logged?.id}/undo`, { method: "POST", cookie })).ok,
        action,
      ).toBe(true);
    }
    expect((await service().listAcquisitions(id)).acquisitions[0]?.state).toBe("pending");
    expect((await service().listSources(id)).sources).toEqual([]);
    expect(await new Library(env.DB, id).getItem(saved.itemId)).toBeNull();
  });

  it("logs an accept for a page already kept, and its undo leaves the item (#340)", async () => {
    const { id, cookie } = await createUser();
    const at = Date.now();
    const kept = await new Library(env.DB, id).createItem("https://www.example.com/kept-page/");
    const acquisitionId = crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO acquisitions (id, user_id, url, title, reason, origin, state, created_at, updated_at)
       VALUES (?, ?, 'https://example.com/kept-page', 'Kept', 'Fits your reading', 'web_search', 'pending', ?, ?)`,
    )
      .bind(acquisitionId, id, at, at)
      .run();
    const accepted = await service().acceptAcquisition(caller(id), { acquisitionId });
    if ("error" in accepted) throw new Error(accepted.error);
    expect(accepted.itemId).toBe(kept.id);
    const { activities } = ActivityList.parse(await (await call("/activity", { cookie })).json());
    const logged = activities.find((a) => a.action === "accept_acquisition");
    expect(logged).toMatchObject({ role: "assistant", targetId: kept.id });
    expect((await call(`/activity/${logged?.id}/undo`, { method: "POST", cookie })).ok).toBe(true);
    expect((await service().listAcquisitions(id)).acquisitions[0]?.state).toBe("pending");
    expect(await new Library(env.DB, id).getItem(kept.id)).not.toBeNull();
  });
});

describe("the old MCP address on the API host", () => {
  it("says where the MCP server moved", async () => {
    for (const path of ["/mcp", "/authorize"]) {
      const response = await call(path, { method: "POST", body: "{}" });
      expect(response.status).toBe(410);
      expect(
        ((await response.json()) as { error_description: string }).error_description,
      ).toContain(`${env.MCP_ORIGIN}/mcp`);
    }
  });
});
