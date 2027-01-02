/**
 * Milestone 12: the Encyclopedia without the model. Source pages, the page kinds catalogue, the
 * rules every body must pass, page actions with undo, delete and restore, typed links, the settle
 * timer, search and the routes the web app reads.
 */
import { env } from "cloudflare:test";
import {
  Activity,
  ActivityList,
  CardList,
  EncyclopediaIndex,
  ItemEnrichment,
  Page,
  PageKindList,
  PageList,
  SearchResponse,
  UNDO_REFUSED,
} from "@library/schema";
import { beforeEach, describe, expect, it } from "vitest";
import { encyclopediaTools } from "../src/agent/encyclopedia";
import { memoryRunNotes } from "../src/agent/run-notes";
import { dueForCompile } from "../src/agent/schedule";
import type { ToolHost } from "../src/agent/tools";
import { EncyclopediaActions } from "../src/encyclopedia/actions";
import { compilePrompt, planCompile } from "../src/encyclopedia/compile";
import { evidenceWeight } from "../src/encyclopedia/pages";
import {
  giveBackUnfinishedStyle,
  pendingStatements,
  SETTLE_MS,
  takePending,
} from "../src/encyclopedia/pending";
import {
  checkBody,
  MAX_PAGE_CHARS,
  replaceSection,
  withoutSources,
} from "../src/encyclopedia/text";
import { call, createUser, resetModels, testEnv, vectors } from "./helpers";
import { article, highlightPassage, saveAndProcess } from "./intelligence";

beforeEach(() => {
  resetModels();
});

async function json<T>(
  path: string,
  cookie: string,
  parse: { parse(v: unknown): T },
  init: RequestInit = {},
) {
  const response = await call(path, { cookie, ...init });
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return parse.parse(await response.json());
}

const ARCHIVING = article("Link rot and archiving", [
  "Half of all links cited in court opinions stop working within a decade.",
  "Archiving a snapshot of every saved page keeps the original text available.",
]);
const QUEUES = article("Backpressure in message queues", [
  "A queue that accepts work faster than it drains will eventually run out of memory.",
  "Backpressure tells the producer to slow down before that happens.",
]);

/** A saved, enriched item with its source page. */
async function saved(cookie: string, path: string, html = ARCHIVING) {
  return saveAndProcess(cookie, `https://example.com/${path}`, html);
}

async function pageOf(cookie: string, id: string) {
  return json(`/pages/${id}`, cookie, Page);
}

/** A concept page written by the Librarian, straight through its actions. */
async function concept(userId: string, title: string, body: string, kind = "concept") {
  const result = await new EncyclopediaActions(env.DB, userId).createPage({
    kind,
    title,
    summary: `An overview of ${title.toLowerCase()}.`,
    body,
    reason: "test",
  });
  if ("error" in result) throw new Error(result.error);
  return result;
}

describe("the page kinds catalogue", () => {
  it("is data, seeded with source, topic, concept, technology, organisation, person and answer", async () => {
    const { cookie } = await createUser();
    const { kinds } = await json("/page-kinds", cookie, PageKindList);
    expect(kinds.map((k) => k.key).sort()).toEqual(
      ["answer", "concept", "organisation", "person", "source", "technology", "topic"].sort(),
    );
    expect(kinds.every((k) => k.addedBy === "seed" && k.definition)).toBe(true);
  });

  it("grows when the Librarian adds a kind, and undo retires it", async () => {
    const { id, cookie } = await createUser();
    const actions = new EncyclopediaActions(env.DB, id);
    const added = await actions.addPageKind({
      key: "event",
      name: "Event",
      definition: "Something that happened at a time and place: a conference, a launch, an outage.",
      reason: "Several saved items are about one conference",
    });
    if (!("ok" in added)) throw new Error(added.error);
    expect((await json("/page-kinds", cookie, PageKindList)).kinds.map((k) => k.key)).toContain(
      "event",
    );
    expect(
      await actions.addPageKind({
        key: "Not A Key!",
        name: "Bad",
        definition: "Not a valid key at all.",
        reason: "x",
      }),
    ).toMatchObject({ error: expect.any(String) });
    // Another account does not see it.
    const other = await createUser();
    expect(
      (await json("/page-kinds", other.cookie, PageKindList)).kinds.map((k) => k.key),
    ).not.toContain("event");

    const undone = await call(`/activity/${added.activityId}/undo`, { method: "POST", cookie });
    const twice = await call(`/activity/${added.activityId}/undo`, { method: "POST", cookie });
    expect([twice.status, await twice.json()]).toEqual([409, { error: UNDO_REFUSED.already }]);
    expect(undone.status).toBe(200);
    const after = await json("/page-kinds", cookie, PageKindList);
    expect(after.kinds.find((k) => k.key === "event")?.status).toBe("retired");
  });
});

describe("source pages", () => {
  it("are written for every saved item from its summary, each sentence citing the item", async () => {
    const { cookie } = await createUser();
    const itemId = await saved(cookie, "link-rot");
    const { pages } = await json("/pages?kind=source", cookie, PageList);
    expect(pages).toHaveLength(1);
    const page = await pageOf(cookie, pages[0]?.id ?? "");
    expect(page.kind).toBe("source");
    expect(page.item?.id).toBe(itemId);
    expect(page.body).toContain("## Summary");
    expect(page.body).toContain("## Key points");
    expect(page.body).toContain(`[item:${itemId}]`);
    expect(page.citations.map((c) => c.itemId)).toEqual(expect.arrayContaining([itemId]));
    expect(page.revisions[0]).toMatchObject({ cause: "source", reason: null });
  });

  it("have no search entry: their item has one, before and after Deleted (decision 1854)", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await saved(cookie, "one-entry");
    const entries = async () =>
      (
        await env.DB.prepare("SELECT kind, target_id FROM search_index WHERE user_id = ?")
          .bind(userId)
          .all()
      ).results;
    expect(await entries()).toEqual([{ kind: "item", target_id: itemId }]);
    await call(`/items/${itemId}`, { method: "DELETE", cookie });
    await call(`/items/${itemId}/restore`, { method: "POST", cookie });
    expect(await entries()).toEqual([{ kind: "item", target_id: itemId }]);
  });

  it("weigh evidence: highlights and notes above Done, Reference, then unread and the Archive", () => {
    const at = (shelf: "reading" | "reference" | "done" | "stacks", progress = "unread") =>
      evidenceWeight("item", { shelf, progress });
    expect(evidenceWeight("highlight", { shelf: "stacks", progress: "unread" })).toBe(1);
    expect(evidenceWeight("note", { shelf: "reading", progress: "unread" })).toBe(1);
    expect(1).toBeGreaterThan(at("done"));
    expect(at("done")).toBeGreaterThan(at("reference"));
    expect(at("reference")).toBeGreaterThan(at("reading", "started"));
    expect(at("reading", "started")).toBeGreaterThan(at("reading"));
    expect(at("reading")).toBe(at("stacks"));
  });
});

describe("what a body may say", () => {
  const sources = new Map([
    [
      "item:a",
      {
        ref: { type: "item" as const, id: "a" },
        text: "Half of all links stop working within a decade.",
      },
    ],
    [
      "highlight:h",
      { ref: { type: "highlight" as const, id: "h" }, text: "Archiving keeps the original text." },
    ],
  ]);

  it("accepts cited English sentences with word-for-word quotes", () => {
    const body = `Links decay quickly over the years [item:a]. The source puts it plainly: “Archiving keeps the original text” [highlight:h].`;
    expect(checkBody(body, sources)).toEqual({
      aboutLibrary: [],
      uncited: [],
      unknown: [],
      misquoted: [],
      invented: [],
      notEnglish: false,
      tooLong: false,
    });
  });

  it("refuses an uncited sentence, an outside fact, a web link, a misquote and other languages", () => {
    const problems = checkBody(
      [
        "Links decay quickly over the years [item:a].",
        "The Internet Archive was founded in 1996.", // outside knowledge: cites nothing
        "See https://web.archive.org for more [item:web].", // a web result is not a library source
        "The author writes “Archiving saves everything” [highlight:h].",
      ].join(" "),
      sources,
    );
    expect(problems.uncited).toEqual(["The Internet Archive was founded in 1996."]);
    expect(problems.unknown).toEqual(["item:web"]);
    expect(problems.misquoted).toEqual(["Archiving saves everything"]);
    expect(
      checkBody(
        "Die Hälfte aller Links ist nach zehn Jahren nicht mehr erreichbar, und das ist ein Problem für die Archive [item:a]. Der Autor sagt, dass man eine Kopie der Seite auf dem eigenen Rechner sichern sollte, und nicht nur den Link [item:a].",
        sources,
      ).notEnglish,
    ).toBe(true);
    expect(checkBody(`${"Links decay in the end [item:a]. ".repeat(400)}`, sources).tooLong).toBe(
      true,
    );
  });

  it("refuses sentences and headings about the library, the owner or reading state (decision 561)", () => {
    const body = [
      "## Harness engineering (unread)",
      "The owner highlighted a sentence on trust [highlight:h].",
      "A saved post covers link rot [item:a].",
      "It is known only from key points [item:a].",
      "The second report is still unread [item:a].",
      "Links decay quickly over the years [item:a].",
      "The author writes “Archiving keeps the original text” [highlight:h].",
    ].join("\n\n");
    expect(checkBody(body, sources).aboutLibrary).toEqual([
      "Harness engineering (unread)",
      "The owner highlighted a sentence on trust [highlight:h].",
      "A saved post covers link rot [item:a].",
      "It is known only from key points [item:a].",
      "The second report is still unread [item:a].",
    ]);
    // The title and summary are held to it too.
    expect(
      checkBody("Links decay [item:a].", sources, {
        heading: "Link rot\n\nWhat the library holds on link rot.",
      }).aboutLibrary,
    ).toEqual(["What the library holds on link rot."]);
    // The curly apostrophe counts; words that only sound alike in other subjects pass.
    expect(
      checkBody("## Careers (owner’s highlights)\n\nSkills matter [item:a].", sources).aboutLibrary,
    ).toEqual(["Careers (owner’s highlights)"]);
    expect(
      checkBody(
        "Mail clients show a count of unread messages [item:a]. Gmail shows unread items in bold, Pocket opens a saved article offline, a task moves to (Done) once closed, and nothing about the wiki says this page is final [item:a]. In the editor the syntax was highlighted, a saved page loads offline, and readers are reading and writing more [item:a]. The unread count badge sits on the icon, and an unread flag marks one unread message [item:a]. A talk opens with its key points [item:a]. The functions in the library are pure, and the library contains a retry helper [item:a]. Only the owner of the contract may upgrade it, and the owner's equity grows [item:a].",
        sources,
      ).aboutLibrary,
    ).toEqual([]);
    // A quote may say anything; source pages are written from their item and not checked.
    expect(
      checkBody("The archivist says “the owner keeps every copy safe” [item:a].", sources)
        .aboutLibrary,
    ).toEqual([]);
    expect(checkBody(body, sources, { style: false }).aboutLibrary).toEqual([]);
    // An edit is not refused for sentences it did not write.
    const before = "## Old\n\nThe owner highlighted a sentence on trust [highlight:h].";
    expect(
      checkBody(`${before}\n\n## New\n\nLinks decay quickly [item:a].`, sources, { before })
        .aboutLibrary,
    ).toEqual([]);
  });

  it("rewrites one section and leaves the others exactly as they were", () => {
    const body =
      "Lead sentence [item:a].\n\n## History\nOld history [item:a].\n\n## Practice\nKeep this   exactly [item:a].";
    const next = replaceSection(body, "History", "New history [item:a].");
    expect(next).toContain("## History\n\nNew history [item:a].");
    expect(next).not.toContain("Old history");
    expect(next).toContain("Keep this   exactly [item:a].");
    expect(next.startsWith("Lead sentence [item:a].")).toBe(true);
  });

  it("renames a section in place, so a heading is not left behind under a second one", () => {
    const body =
      "Lead [item:a].\n\n## Harness engineering (unread)\nOld text [item:a].\n\n## Last\nKept [item:a].";
    const next = replaceSection(
      body,
      "Harness engineering (unread)",
      "New text [item:a].",
      "Harness engineering",
    );
    expect(next).toContain("## Harness engineering\n\nNew text [item:a].");
    expect(next).not.toContain("(unread)");
    expect(next.indexOf("## Harness engineering")).toBeLessThan(next.indexOf("## Last"));
  });

  it("puts a new lead before the first section of a page that had none (#262)", () => {
    const body = "## History\nOld history [item:a].\n\n## Practice\nKept [item:a].";
    const next = replaceSection(body, "", "A new lead [item:a].");
    expect(next.startsWith("A new lead [item:a].\n\n## History")).toBe(true);
    expect(next.endsWith("Kept [item:a].")).toBe(true);
  });

  it("drops what rests only on a withdrawn source", () => {
    const body = "Both agree here [item:a] [item:b].\n\n## Only A\nThis rests on A alone [item:a].";
    const next = withoutSources(body, new Set(["item:a"]));
    expect(next).toContain("Both agree here [item:b].");
    expect(next).not.toContain("Only A");
  });
});

describe("pages written by the Librarian", () => {
  it("are refused when the body breaks the rules, and the reason says why", async () => {
    const { id, cookie } = await createUser();
    const itemId = await saved(cookie, "rules");
    const actions = new EncyclopediaActions(env.DB, id);
    const refused = await actions.createPage({
      kind: "concept",
      title: "Link rot",
      summary: "Links that stop working.",
      body: `Links decay quickly over the years [item:${itemId}]. The Internet Archive was founded in 1996.`,
      reason: "test",
    });
    expect(refused).toMatchObject({ error: expect.stringContaining("cite nothing") });
    expect(
      await actions.createPage({ kind: "source", title: "x", summary: "", body: "x", reason: "x" }),
    ).toMatchObject({ error: expect.any(String) });
    expect(
      await actions.createPage({
        kind: "nonsense",
        title: "x",
        summary: "",
        body: "x",
        reason: "x",
      }),
    ).toMatchObject({ error: expect.any(String) });
    expect((await json("/pages?kind=concept", cookie, PageList)).pages).toEqual([]);
  });

  it("lose their vectors when the Librarian's tools retire or merge them away (#261)", async () => {
    const { id, cookie } = await createUser();
    const itemId = await saved(cookie, "vectors", QUEUES);
    const cite = `[item:${itemId}]`;
    const host: ToolHost = {
      env: () => testEnv,
      userId: () => id,
      run: () => null,
      notes: memoryRunNotes(),
    };
    const tools = new Map(encyclopediaTools(host).map((t) => [t.name, t]));
    const run = (name: string, args: unknown) =>
      tools.get(name)?.execute(args as never, { conversationId: "c" } as never, {} as never);
    const kept = await concept(id, "Message queues", `Queues hold work ${cite}.`);
    const twin = await concept(id, "Message brokers", `Brokers hold work ${cite}.`);
    const lone = await concept(id, "Dead letters", `Some work never succeeds ${cite}.`);
    for (const pageId of [twin.pageId, lone.pageId])
      for (const kind of ["page", "concept_page"])
        vectors.vectors.set(`${id}|${kind}:${pageId}`, { id: `${kind}:${pageId}`, values: [1] });
    await run("merge_pages", {
      fromPageId: twin.pageId,
      intoPageId: kept.pageId,
      body: `Queues, also called brokers, hold work ${cite}.`,
      reason: "Same thing",
    });
    await run("retire_page", { pageId: lone.pageId, reason: "Nothing supports it" });
    for (const pageId of [twin.pageId, lone.pageId])
      for (const kind of ["page", "concept_page"])
        expect(vectors.vectors.has(`${id}|${kind}:${pageId}`)).toBe(false);
  });

  it("are filed under several parents with typed links (part_of, made_by)", async () => {
    const { id, cookie } = await createUser();
    const itemId = await saved(cookie, "links", QUEUES);
    const cite = `[item:${itemId}]`;
    const org = await concept(
      id,
      "Example Labs",
      `Example Labs publishes the queue study ${cite}.`,
      "organisation",
    );
    const topic = await concept(
      id,
      "Distributed systems",
      `Queues are a part of distributed systems ${cite}.`,
    );
    const actions = new EncyclopediaActions(env.DB, id);
    const created = await actions.createPage({
      kind: "technology",
      title: "Backpressure",
      summary: "Slowing the producer down.",
      body: `Backpressure tells the producer to slow down before memory runs out ${cite}.`,
      reason: "test",
      parents: [
        { pageId: topic.pageId, relation: "part_of", explanation: "A technique in the field" },
        {
          pageId: org.pageId,
          relation: "made_by",
          explanation: "Described by the study's authors",
        },
      ],
    });
    if ("error" in created) throw new Error(created.error);
    const page = await pageOf(cookie, created.pageId);
    expect(page.links.map((l) => [l.relation.key, l.direction, l.page.id]).sort()).toEqual(
      [
        ["made_by", "out", org.pageId],
        ["part_of", "out", topic.pageId],
      ].sort(),
    );
    // The parent sees the link from its side.
    const parent = await pageOf(cookie, topic.pageId);
    expect(parent.links).toEqual([
      expect.objectContaining({
        direction: "in",
        page: expect.objectContaining({ id: created.pageId }),
      }),
    ]);
  });

  it("split, merge and retire, and each is undone from the activity log", async () => {
    const { id, cookie } = await createUser();
    const itemId = await saved(cookie, "split", QUEUES);
    const cite = `[item:${itemId}]`;
    const big = await concept(
      id,
      "Message queues",
      `Queues hold work until it is done ${cite}.\n\n## Backpressure\nBackpressure tells the producer to slow down ${cite}.`,
    );
    const actions = new EncyclopediaActions(env.DB, id);

    const split = await actions.splitPage({
      pageId: big.pageId,
      body: `Queues hold work until it is done ${cite}.`,
      parts: [
        {
          kind: "concept",
          title: "Backpressure",
          summary: "Slowing the producer down.",
          body: `Backpressure tells the producer to slow down ${cite}.`,
        },
      ],
      reason: "The page covered two things",
    });
    if ("error" in split) throw new Error(split.error);
    const queues = await pageOf(cookie, big.pageId);
    expect(queues.body).not.toContain("## Backpressure");
    const part = (await json("/pages?kind=concept", cookie, PageList)).pages.find(
      (p) => p.title === "Backpressure",
    );
    expect(part?.title).toBe("Backpressure");
    expect((await pageOf(cookie, part?.id ?? "")).links).toEqual([
      expect.objectContaining({
        relation: expect.objectContaining({ key: "part_of" }),
        direction: "out",
      }),
    ]);

    expect(
      (await call(`/activity/${split.activityId}/undo`, { method: "POST", cookie })).status,
    ).toBe(200);
    expect((await pageOf(cookie, big.pageId)).body).toContain("## Backpressure");
    expect((await call(`/pages/${part?.id}`, { cookie })).status).toBe(404);
    // The part's link went with it (#262).
    const link = await env.DB.prepare(
      "SELECT deleted_at FROM page_links WHERE source_page_id = ? AND target_page_id = ?",
    )
      .bind(part?.id, big.pageId)
      .first<{ deleted_at: number | null }>();
    expect(link?.deleted_at).not.toBeNull();
    // Two parts with one title are refused before anything is written.
    expect(
      await actions.splitPage({
        pageId: big.pageId,
        body: `Queues hold work until it is done ${cite}.`,
        parts: [1, 2].map(() => ({
          kind: "concept",
          title: "Backpressure",
          summary: "Slowing the producer down.",
          body: `Backpressure tells the producer to slow down ${cite}.`,
        })),
        reason: "test",
      }),
    ).toEqual({ error: "two parts have the same title" });

    const twin = await concept(
      id,
      "Message brokers",
      `Brokers hold work until it is done ${cite}.`,
    );
    // Both pages already link to a third the same way: after the merge the kept page keeps one
    // link, and the twin's is deleted rather than left pointing at a retired page (#262).
    const field = await concept(id, "Distributed systems", `Systems share work ${cite}.`);
    for (const pageId of [twin.pageId, big.pageId]) {
      const linked = await actions.linkPages({
        fromPageId: pageId,
        toPageId: field.pageId,
        relation: "part_of",
        explanation: "Part of the field",
        reason: "test",
      });
      if ("error" in linked) throw new Error(linked.error);
    }
    const merged = await actions.mergePages({
      fromPageId: twin.pageId,
      intoPageId: big.pageId,
      body: `Queues, also called brokers, hold work until it is done ${cite}.`,
      reason: "Same thing",
    });
    if ("error" in merged) throw new Error(merged.error);
    const from = await pageOf(cookie, twin.pageId);
    expect(from.status).toBe("retired");
    const { results: fieldLinks } = await env.DB.prepare(
      "SELECT source_page_id FROM page_links WHERE target_page_id = ? AND deleted_at IS NULL",
    )
      .bind(field.pageId)
      .all<{ source_page_id: string }>();
    expect(fieldLinks.map((l) => l.source_page_id)).toEqual([big.pageId]);
    expect(from.mergedInto).toBe(big.pageId);
    expect(
      (await call(`/activity/${merged.activityId}/undo`, { method: "POST", cookie })).status,
    ).toBe(200);
    expect((await pageOf(cookie, twin.pageId)).status).toBe("active");
    // Undo brings the twin's link back.
    const restoredLinks = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM page_links WHERE target_page_id = ? AND deleted_at IS NULL",
    )
      .bind(field.pageId)
      .first<{ n: number }>();
    expect(restoredLinks?.n).toBe(2);

    const retired = await actions.retirePage(twin.pageId, "Nothing supports it any more");
    if ("error" in retired) throw new Error(retired.error);
    expect((await pageOf(cookie, twin.pageId)).status).toBe("retired");
    // Retiring took the page out of meaning-based search; undoing it puts the page back (#261).
    vectors.vectors.delete(`${id}|page:${twin.pageId}`);
    expect(
      (await call(`/activity/${retired.activityId}/undo`, { method: "POST", cookie })).status,
    ).toBe(200);
    expect((await pageOf(cookie, twin.pageId)).status).toBe("active");
    expect(vectors.vectors.has(`${id}|page:${twin.pageId}`)).toBe(true);

    const log = Activity.array().parse(
      ((await (await call("/activity", { cookie })).json()) as { activities: unknown[] })
        .activities,
    );
    expect(log.filter((a) => a.reason).length).toBeGreaterThanOrEqual(4);
  });

  it("must split rather than pass the size limit", async () => {
    const { id, cookie } = await createUser();
    const itemId = await saved(cookie, "size", QUEUES);
    const page = await concept(id, "Queues", `Queues hold work until it is done [item:${itemId}].`);
    const long = `The producer should slow down when the queue is full [item:${itemId}]. `.repeat(
      Math.ceil(MAX_PAGE_CHARS / 70) + 5,
    );
    const result = await new EncyclopediaActions(env.DB, id).writeSection({
      pageId: page.pageId,
      heading: "Backpressure",
      text: long,
      reason: "test",
    });
    expect(result).toMatchObject({ error: expect.stringContaining("split_page") });
  });
});

describe("deleting a source", () => {
  it("withdraws it from every page in one Bulletin entry, and Restore brings it all back", async () => {
    const { id, cookie } = await createUser();
    const a = await saved(cookie, "a");
    const b = await saved(cookie, "b", QUEUES);
    const page = await concept(
      id,
      "Keeping things",
      `Links stop working within a decade [item:${a}].\n\n## Queues\nQueues hold work until it is done [item:${b}].`,
    );
    const before = await pageOf(cookie, page.pageId);

    expect((await call(`/items/${a}`, { method: "DELETE", cookie })).ok).toBe(true);
    const after = await pageOf(cookie, page.pageId);
    expect(after.body).not.toContain(a);
    expect(after.body).toContain(`[item:${b}]`);
    expect(after.revision).toBe(before.revision + 1);
    expect(after.revisions[0]).toMatchObject({ cause: "deletion" });
    const { pages: sources } = await json("/pages?kind=source", cookie, PageList);
    expect(sources.map((p) => p.itemId)).not.toContain(a);

    const { cards } = await json("/bulletin", cookie, CardList);
    const changes = cards.filter((c) => c.kind === "changes");
    expect(changes).toHaveLength(1);
    // One changes card, a line per change, each with its undo (decision 212).
    expect(changes[0]?.lines.length).toBeGreaterThan(0);
    expect(changes[0]?.actions.map((a) => a.key)).toEqual(
      expect.arrayContaining(changes[0]?.lines.map((l) => `undo:${l.activityId}`) ?? []),
    );

    expect((await call(`/items/${a}/restore`, { method: "POST", cookie })).ok).toBe(true);
    const restored = await pageOf(cookie, page.pageId);
    expect(restored.body).toBe(before.body);
    expect(restored.status).toBe("active");
    expect((await json("/pages?kind=source", cookie, PageList)).pages).toHaveLength(2);
  });

  it("retires a page that rested only on it", async () => {
    const { id, cookie } = await createUser();
    const a = await saved(cookie, "only");
    const page = await concept(id, "Link rot", `Links stop working within a decade [item:${a}].`);
    await call(`/items/${a}`, { method: "DELETE", cookie });
    expect((await pageOf(cookie, page.pageId)).status).toBe("retired");
  });
});

describe("new material", () => {
  it("waits for activity to settle before a compile", async () => {
    const { id, cookie } = await createUser();
    const itemId = await saved(cookie, "settle");
    const marked = await env.DB.prepare(
      "SELECT target_id FROM encyclopedia_pending WHERE user_id = ?",
    )
      .bind(id)
      .all<{ target_id: string }>();
    expect(marked.results.map((r) => r.target_id)).toContain(itemId);
    const user = await env.DB.prepare(
      "SELECT encyclopedia_activity_at AS at FROM users WHERE id = ?",
    )
      .bind(id)
      .first<{ at: number }>();
    expect(await dueForCompile(env.DB, (user?.at ?? 0) + 60_000, 100_000)).not.toContain(id);
    expect(await dueForCompile(env.DB, (user?.at ?? 0) + SETTLE_MS + 60_000, 100_000)).toContain(
      id,
    );
  });

  it("is marked by a highlight, a note and Done", async () => {
    const { id, cookie } = await createUser();
    const itemId = await saved(cookie, "marks");
    await env.DB.prepare("UPDATE encyclopedia_pending SET taken_at = 1 WHERE user_id = ?")
      .bind(id)
      .run();
    const untaken = async () =>
      (
        await env.DB.prepare(
          "SELECT COUNT(*) AS n FROM encyclopedia_pending WHERE user_id = ? AND taken_at IS NULL",
        )
          .bind(id)
          .first<{ n: number }>()
      )?.n;
    expect(await untaken()).toBe(0);
    await highlightPassage(cookie, itemId, "Half of all links", "Worth a page of its own");
    expect(await untaken()).toBe(1);
    await env.DB.prepare("UPDATE encyclopedia_pending SET taken_at = 1 WHERE user_id = ?")
      .bind(id)
      .run();
    expect(
      (
        await call(`/items/${itemId}/shelf`, {
          method: "PUT",
          cookie,
          body: JSON.stringify({ shelf: "done" }),
        })
      ).ok,
    ).toBe(true);
    expect(await untaken()).toBe(1);
  });
});

describe("reading the Encyclopedia", () => {
  it("lists pages by kind and Topic with the latest changes, and has no page edit route", async () => {
    const { id, cookie } = await createUser();
    const itemId = await saved(cookie, "home");
    await concept(id, "Link rot", `Links stop working within a decade [item:${itemId}].`);
    const home = await json("/encyclopedia", cookie, EncyclopediaIndex);
    expect(home.kinds.find((k) => k.key === "concept")?.pages).toBe(1);
    expect(home.topics.map((t) => t.page.title)).toContain("Personal Knowledge Management");
    expect(home.recent[0]?.page.title).toBe("Link rot");
    const [page] = (await json("/pages?kind=concept", cookie, PageList)).pages;
    for (const method of ["PUT", "PATCH", "DELETE"])
      expect((await call(`/pages/${page?.id}`, { method, cookie, body: "{}" })).status).toBe(404);
  });

  it("finds a Topic's page by the Topic, and names it with the item's Topics (#929)", async () => {
    const { cookie } = await createUser();
    const itemId = await saved(cookie, "topic-page");
    // The home gives a new Topic its page.
    await json("/encyclopedia", cookie, EncyclopediaIndex);
    const { topics } = ItemEnrichment.parse(
      await (await call(`/items/${itemId}/enrichment`, { cookie })).json(),
    );
    const topic = topics.find((t) => t.pageId);
    const { pages } = await json(`/pages?topicId=${topic?.id}`, cookie, PageList);
    expect(pages.map((p) => [p.kind, p.topicId])).toEqual([["topic", topic?.id]]);
    expect(topic?.pageId).toBe(pages[0]?.id);
    // Another member's Topic is no Topic of theirs.
    const other = await createUser();
    expect((await json(`/pages?topicId=${topic?.id}`, other.cookie, PageList)).pages).toEqual([]);
  });

  it("finds a page by the words of its name, each from its start (#932)", async () => {
    const { id, cookie } = await createUser();
    const itemId = await saved(cookie, "by-name");
    await json("/encyclopedia", cookie, EncyclopediaIndex);
    const body = `Links stop working within a decade [item:${itemId}].`;
    await concept(id, "The rotten link", body);
    await concept(id, "Link rot", body);
    await concept(id, "Émile Rot", body);
    const named = async (q: string, more = "") => {
      const list = await json(`/pages?${new URLSearchParams({ q })}${more}`, cookie, PageList);
      expect(list.next).toBeNull();
      return list.pages.map((page) => page.title);
    };
    // Every word, in any order, with no case and no accent; the names that begin with it first.
    expect(await named("LINK", "&kind=concept")).toEqual(["Link rot", "The rotten link"]);
    expect((await named("rot", "&kind=concept")).sort()).toEqual([
      "Link rot",
      "The rotten link",
      "Émile Rot",
    ]);
    expect(await named("ro lin", "&kind=concept")).toHaveLength(2);
    expect(await named("emile")).toEqual(["Émile Rot"]);
    expect(await named("rot", "&kind=person")).toEqual([]);
    expect(await named("rot", "&limit=1")).toHaveLength(1);
    // In the name, not in what the page says, and never as an operator of the index.
    expect(await named("decade")).toEqual([]);
    expect(await named('" OR *')).toEqual([]);
    expect(await named("***")).toEqual([]);
    // A Topic nothing is written on yet, and a source page under its item's name.
    expect(await named("personal know")).toEqual(["Personal Knowledge Management"]);
    const [source] = (await json("/pages?kind=source", cookie, PageList)).pages;
    expect(await named(source?.title ?? "", "&kind=source")).toEqual([source?.title]);
    const other = await createUser();
    expect((await json("/pages?q=rot", other.cookie, PageList)).pages).toEqual([]);
  });

  it("says of a change whether what it was made to can still be opened (#926)", async () => {
    const { id, cookie } = await createUser();
    const itemId = await saved(cookie, "log-link");
    const made = await concept(id, "Link rot", `Links stop working [item:${itemId}].`);
    const log = async () =>
      (await json("/activity?about=encyclopedia", cookie, ActivityList)).activities.find(
        (a) => a.targetId === made.pageId,
      );
    expect((await log())?.there).toBe(true);
    await env.DB.prepare("UPDATE pages SET deleted_at = 1 WHERE id = ?").bind(made.pageId).run();
    expect((await log())?.there).toBe(false);
  });

  it("lists a changed page once, with how often and why it changed this week (#377)", async () => {
    const { id, cookie } = await createUser();
    const itemId = await saved(cookie, "home-changes");
    const actions = new EncyclopediaActions(env.DB, id);
    const quiet = await concept(id, "Bit rot", `Stored bits decay [item:${itemId}].`);
    const busy = await concept(
      id,
      "Link rot",
      `Links stop working within a decade [item:${itemId}].`,
    );
    // The Librarian comes back to one page four more times in a day.
    for (const [n, cause] of (["compile", "upkeep", "upkeep", "comment"] as const).entries()) {
      const written = await actions.writeSection({
        pageId: busy.pageId,
        heading: "History",
        text: `Round ${n + 1}: links stop working [item:${itemId}].`,
        reason: "test",
        cause,
      });
      expect(written).not.toHaveProperty("error");
    }
    // A change of ten days ago is the page's latest, and none of this week's.
    await env.DB.prepare("UPDATE page_revisions SET created_at = ? WHERE page_id = ?")
      .bind(Date.now() - 10 * 24 * 60 * 60 * 1000, quiet.pageId)
      .run();
    const home = await json("/encyclopedia", cookie, EncyclopediaIndex);
    const rows = home.recent.filter((r) => r.page.kind === "concept");
    expect(rows.map((r) => r.page.title)).toEqual(["Link rot", "Bit rot"]);
    expect(rows[0]).toMatchObject({ changes: 5, cause: "comment" });
    // What the changes were, the newest first, each once.
    expect(rows[0]?.causes).toEqual(["comment", "upkeep", "compile"]);
    expect(rows[0]?.page.summary).toBe("An overview of link rot.");
    expect(rows[1]).toMatchObject({ changes: 0, causes: [], cause: "compile" });
  });

  it("keeps every changed page on the home when one page is revised hundreds of times (#377)", async () => {
    const { id, cookie } = await createUser();
    const itemId = await saved(cookie, "home-flood");
    const names = ["Bit rot", "Link rot", "Format rot", "Media rot", "Software rot", "Data rot"];
    for (const name of names) await concept(id, name, `Stored things decay [item:${itemId}].`);
    const busy = await concept(id, "Upkeep", `Upkeep is revised often [item:${itemId}].`);
    // A re-compile or a long upkeep run: 450 more revisions of one page, all of today.
    const at = Date.now();
    await env.DB.batch([
      env.DB.prepare(
        `WITH RECURSIVE n(i) AS (SELECT 2 UNION ALL SELECT i + 1 FROM n WHERE i < 451)
         INSERT INTO page_revisions (id, user_id, page_id, revision, title, summary, body, cause, created_at)
         SELECT ?1 || '-' || i, ?2, ?1, i, 'Upkeep', '', 'Upkeep is revised often.', 'upkeep', ?3 + i FROM n`,
      ).bind(busy.pageId, id, at),
      env.DB.prepare("UPDATE pages SET revision = 451, updated_at = ? WHERE id = ?").bind(
        at + 451,
        busy.pageId,
      ),
    ]);
    const home = await json("/encyclopedia", cookie, EncyclopediaIndex);
    const rows = home.recent.filter((r) => r.page.kind === "concept");
    // The busy page once, first, with every change of the week counted; the others keep their
    // place, so the home has its six tiles.
    expect(rows[0]).toMatchObject({ changes: 451, cause: "upkeep", causes: ["upkeep", "compile"] });
    expect(rows[0]?.page.title).toBe("Upkeep");
    expect(rows.map((r) => r.page.title).sort()).toEqual([...names, "Upkeep"].sort());
    for (const row of rows.slice(1)) expect(row).toMatchObject({ changes: 1, causes: ["compile"] });
  });

  it("leaves a Topic with no item and no page out of the home's index (#377)", async () => {
    const { id, cookie } = await createUser();
    await saved(cookie, "home-topics");
    await env.DB.prepare(
      "INSERT INTO topics (id, user_id, name, created_at, updated_at) VALUES (?, ?, 'Nothing yet', ?, ?)",
    )
      .bind(crypto.randomUUID(), id, Date.now(), Date.now())
      .run();
    const home = await json("/encyclopedia", cookie, EncyclopediaIndex);
    expect(home.topics.map((t) => t.page.title)).toContain("Personal Knowledge Management");
    expect(home.topics.map((t) => t.page.title)).not.toContain("Nothing yet");
    // Its page exists, and is listed with the pages of its kind.
    const topics = (await json("/pages?kind=topic", cookie, PageList)).pages;
    expect(topics.map((p) => p.title)).toContain("Nothing yet");
  });
  it("finds pages of every kind through search", async () => {
    const { id, cookie } = await createUser();
    const itemId = await saved(cookie, "search");
    await concept(id, "Link rot", `Links stop working within a decade [item:${itemId}].`);
    await concept(
      id,
      "Internet Archive",
      `The archive keeps snapshots of pages [item:${itemId}].`,
      "organisation",
    );
    const search = await json("/search?q=snapshots&kind=page", cookie, SearchResponse);
    expect(search.results.map((r) => [r.kind, r.pageKind])).toContainEqual([
      "page",
      "organisation",
    ]);
    const rot = await json("/search?q=decade&kind=page", cookie, SearchResponse);
    expect(rot.results.map((r) => r.pageKind)).toContain("concept");
  });

  it("keeps the owner's notes on a page out of the Librarian's sources", async () => {
    const { id, cookie } = await createUser();
    const itemId = await saved(cookie, "notes");
    const page = await concept(
      id,
      "Link rot",
      `Links stop working within a decade [item:${itemId}].`,
    );
    const note = await call("/notes", {
      method: "POST",
      cookie,
      body: JSON.stringify({
        targetType: "page",
        targetId: page.pageId,
        body: "My private thought on rot",
      }),
    });
    expect(note.status).toBe(201);
    const { id: noteId } = (await note.json()) as { id: string };
    expect((await pageOf(cookie, page.pageId)).notes.map((n) => n.id)).toEqual([noteId]);
    // A page note cannot be cited.
    const refused = await new EncyclopediaActions(env.DB, id).writeSection({
      pageId: page.pageId,
      heading: "Thoughts",
      text: `The owner thinks it matters [note:${noteId}].`,
      reason: "test",
    });
    expect(refused).toMatchObject({ error: expect.stringContaining(`note:${noteId}`) });
  });
});

describe("pages written before the house style (decision 563)", () => {
  it("are marked for a rewrite of their own, and the compile is told why and how", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await saveAndProcess(
      cookie,
      "https://example.com/style",
      article("Link rot", ["Half of all links stop working within a decade."]),
    );
    const created = await new EncyclopediaActions(env.DB, userId).createPage({
      kind: "concept",
      title: "Link rot",
      summary: "Links that stop working.",
      body: `Links stop working within a decade [item:${itemId}].`,
      reason: "test",
    });
    if ("error" in created) throw new Error(created.error);
    await env.DB.prepare("UPDATE encyclopedia_pending SET taken_at = 1 WHERE user_id = ?")
      .bind(userId)
      .run();
    await env.DB.batch(pendingStatements(env.DB, userId, "page", created.pageId, "style", 0));
    // Renaming needs a section that is there, and never the lead.
    const actions = new EncyclopediaActions(env.DB, userId);
    // A heading written before the house style (the check would refuse it now).
    await env.DB.prepare("UPDATE pages SET body = ? WHERE id = ?")
      .bind(
        `Links stop working within a decade [item:${itemId}].\n\n## History (unread)\n\nLinks stop working [item:${itemId}].`,
        created.pageId,
      )
      .run();
    expect(
      await actions.writeSection({
        pageId: created.pageId,
        heading: "Histroy (unread)",
        rename: "History",
        text: `Links stop working [item:${itemId}].`,
        reason: "test",
      }),
    ).toEqual({ error: "no section headed “Histroy (unread)” to rename" });
    expect(
      await actions.writeSection({
        pageId: created.pageId,
        heading: "",
        rename: "Intro",
        text: `Links stop working [item:${itemId}].`,
        reason: "test",
      }),
    ).toEqual({ error: "the lead has no heading to rename" });
    await env.DB.prepare("UPDATE pages SET body = body || ? WHERE id = ?")
      .bind(`\n\n## Background\n\nLinks rot [item:${itemId}].`, created.pageId)
      .run();
    expect(
      await actions.writeSection({
        pageId: created.pageId,
        heading: "History (unread)",
        rename: "Background",
        text: `Links stop working [item:${itemId}].`,
        reason: "test",
      }),
    ).toEqual({
      error:
        "a section is already headed “Background”: fold one into the other and remove it (empty text) first",
    });
    const renamed = await actions.writeSection({
      pageId: created.pageId,
      heading: "History (unread)",
      rename: "History",
      text: `Links decay within a decade [item:${itemId}].`,
      reason: "test",
    });
    expect(renamed).toMatchObject({ ok: true });
    const body = (await actions.pages.row(created.pageId))?.body ?? "";
    expect(body).toContain("## History\n\nLinks decay");
    expect(body).not.toContain("(unread)");

    // A later mark on the page does not take away its house-style rewrite.
    await env.DB.batch(pendingStatements(env.DB, userId, "page", created.pageId, "comment", 1));
    const plan = await planCompile(env.DB, userId);
    expect(plan.rewrite).toEqual([created.pageId]);
    expect(plan.rewriteReasons[created.pageId]).toBe("style");
    const prompt = compilePrompt(plan);
    expect(prompt).toContain("rewrite this whole page: it was written before the house style");
    expect(prompt).toContain("never about the library");
  });

  it("come back after a run that left the page talking about the library", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await saveAndProcess(
      cookie,
      "https://example.com/style-left",
      article("Link rot", ["Half of all links stop working within a decade."]),
    );
    const created = await new EncyclopediaActions(env.DB, userId).createPage({
      kind: "concept",
      title: "Link decay",
      summary: "Links that stop working.",
      body: `Links stop working within a decade [item:${itemId}].`,
      reason: "test",
    });
    if ("error" in created) throw new Error(created.error);
    await env.DB.prepare("UPDATE pages SET body = ? WHERE id = ?")
      .bind(
        `Links stop working [item:${itemId}].\n\n## History (unread)\n\nLinks rot [item:${itemId}].`,
        created.pageId,
      )
      .run();
    await env.DB.batch(pendingStatements(env.DB, userId, "page", created.pageId, "style", 0));
    const mark = await env.DB.prepare(
      "SELECT id FROM encyclopedia_pending WHERE user_id = ? AND reason = 'style'",
    )
      .bind(userId)
      .first<{ id: string }>();
    const id = mark?.id ?? "";
    const state = () =>
      env.DB.prepare("SELECT taken_at, given_back, reason FROM encyclopedia_pending WHERE id = ?")
        .bind(id)
        .first<{ taken_at: number | null; given_back: number; reason: string }>();
    await takePending(env.DB, userId, [id], 100);
    expect(await giveBackUnfinishedStyle(env.DB, userId, [id], 100)).toEqual([created.pageId]);
    expect(await state()).toEqual({ taken_at: null, given_back: 1, reason: "style" });
    // New material on the page while a run has the mark does not take the house style away.
    await takePending(env.DB, userId, [id], 150);
    await env.DB.batch(pendingStatements(env.DB, userId, "page", created.pageId, "comment", 160));
    expect(await state()).toEqual({ taken_at: null, given_back: 0, reason: "style" });
    // A page the run did not revise is not done, even when the check sees nothing.
    await env.DB.prepare("UPDATE pages SET body = ?, generated_at = 50 WHERE id = ?")
      .bind(
        `Links stop working [item:${itemId}].\n\n## History\n\nLinks rot [item:${itemId}].`,
        created.pageId,
      )
      .run();
    await takePending(env.DB, userId, [id], 170);
    expect(await giveBackUnfinishedStyle(env.DB, userId, [id], 170)).toEqual([created.pageId]);
    expect(await state()).toEqual({ taken_at: null, given_back: 1, reason: "style" });
    // Revised by the run and in the house style: the mark stays taken.
    await env.DB.prepare("UPDATE pages SET generated_at = 250 WHERE id = ?")
      .bind(created.pageId)
      .run();
    await takePending(env.DB, userId, [id], 200);
    expect(await giveBackUnfinishedStyle(env.DB, userId, [id], 200)).toEqual([]);
    // Done: the mark stays taken and is an ordinary one from now on.
    expect(await state()).toEqual({ taken_at: 200, given_back: 1, reason: "restyled" });
  });

  it("leave answers saved from Chat as the owner asked and Chat answered", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await saveAndProcess(
      cookie,
      "https://example.com/style-answer",
      article("Link rot", ["Half of all links stop working within a decade."]),
    );
    const saved = await new EncyclopediaActions(env.DB, userId).createPage({
      kind: "answer",
      title: "What does the library say about link rot?",
      summary: "Links stop working.",
      body: `The sources in the library say links stop working within a decade [item:${itemId}].`,
      reason: "test",
    });
    expect(saved).toMatchObject({ pageId: expect.any(String) });
  });

  it("take a few rewrites per run, so new items still get through", async () => {
    const { id: userId } = await createUser();
    for (const n of [1, 2, 3])
      await env.DB.batch(pendingStatements(env.DB, userId, "page", `style-page-${n}`, "style", 0));
    for (const n of [1, 2, 3, 4, 5, 6])
      await env.DB.batch(pendingStatements(env.DB, userId, "item", `new-item-${n}`, "item", n));
    const plan = await planCompile(env.DB, userId);
    const { results } = await env.DB.prepare(
      `SELECT id, target_id FROM encyclopedia_pending WHERE user_id = ?`,
    )
      .bind(userId)
      .all<{ id: string; target_id: string }>();
    const taken = results
      .filter((r) => plan.pendingIds.includes(r.id))
      .map((r) => r.target_id)
      .sort();
    expect(taken.filter((id) => id.startsWith("new-item"))).toEqual([
      "new-item-1",
      "new-item-2",
      "new-item-3",
      "new-item-4",
    ]);
    expect(taken.filter((id) => id.startsWith("style-page"))).toHaveLength(2);
  });
});
