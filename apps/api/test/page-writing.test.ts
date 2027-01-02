/**
 * What a page may say and what a run is given to write it from (decisions 1830 to 1839): quotes
 * and figures held against the sources, sentences marked as ones to check, evidence told apart by
 * whether a page has it, a page read by its sections, and its versions read and put back.
 */
import { env } from "cloudflare:test";
import { Page, PageList, PageVersion } from "@library/schema";
import { beforeEach, describe, expect, it } from "vitest";
import { encyclopediaTools } from "../src/agent/encyclopedia";
import type { TaskHost } from "../src/agent/host";
import { pageForRun, READ_PAGE_CHARS } from "../src/agent/page-reading";
import { memoryRunNotes } from "../src/agent/run-notes";
import { agentRuntime, type RunReceipt } from "../src/agent/runtime";
import { upkeep } from "../src/agent/tasks/encyclopedia";
import type { ToolHost } from "../src/agent/tools";
import { EncyclopediaActions } from "../src/encyclopedia/actions";
import { askAgain, UNANSWERED } from "../src/encyclopedia/ask";
import { doubt, inventedFigures, passageOf } from "../src/encyclopedia/claims";
import { Comments } from "../src/encyclopedia/comments";
import { compilePrompt, planCompile, planUpkeep, upkeepPrompt } from "../src/encyclopedia/compile";
import { deleteItem, restoreItem } from "../src/encyclopedia/items";
import { checkBody, doubtsIn } from "../src/encyclopedia/text";
import { faux, type RecordedTurn, replay } from "./agent";
import { call, createUser, resetModels, testEnv, vectors } from "./helpers";
import { article, clearQueue, highlightPassage, saveAndProcess } from "./intelligence";

beforeEach(() => {
  resetModels();
  clearQueue();
});

const TEXT = [
  "Half of all links cited in court opinions stop working within a decade of publication.",
  "Archiving a snapshot of every saved page keeps the original text available for readers.",
  "Librarians at Harvard counted 1,200 broken links in a survey of 2,400 opinions.",
];
const ARCHIVING = article("Link rot and archiving", TEXT);

function done<T extends object>(result: T | { error: string }) {
  if ("error" in result) throw new Error(result.error);
  return result as Exclude<T, { error: string }>;
}

async function setUp(name: string) {
  const { id, cookie } = await createUser();
  const itemId = await saveAndProcess(cookie, `https://example.com/${name}`, ARCHIVING);
  const actions = new EncyclopediaActions(env.DB, id);
  return {
    id,
    cookie,
    itemId,
    actions,
    make: async (title: string, body: string, kind = "concept") =>
      done(
        await actions.createPage({ kind, title, summary: `About ${title}.`, body, reason: "test" }),
      ).pageId,
    page: async (pageId: string) =>
      Page.parse(await (await call(`/pages/${pageId}`, { cookie })).json()),
    version: (pageId: string, revision: number) =>
      call(`/pages/${pageId}/revisions/${revision}`, { cookie }),
    putBack: (pageId: string, revision: number) =>
      call(`/pages/${pageId}/revisions/${revision}/restore`, { method: "POST", cookie }),
  };
}

/** The Librarian's page tools as a run of this kind has them. */
function toolsOf(
  userId: string,
  kind: NonNullable<ReturnType<ToolHost["run"]>>["kind"] = "compile",
) {
  const host: ToolHost = {
    env: () => testEnv,
    userId: () => userId,
    run: () => ({ id: "run", kind, highlightId: null }),
    notes: memoryRunNotes(),
  };
  const tools = new Map(encyclopediaTools(host).map((t) => [t.name, t]));
  return async (name: string, args: unknown) => {
    const result = (await tools
      .get(name)
      ?.execute(args as never, { conversationId: "c" } as never, {} as never)) as {
      output: { text: string }[];
      isError?: boolean;
    };
    return { text: result.output[0]?.text ?? "", isError: Boolean(result.isError) };
  };
}

describe("figures and quotes", () => {
  const ref = { type: "item" as const, id: "a" };
  const source = { ref, text: TEXT.join("\n"), about: "- Two thirds of links rot" };
  const sources = new Map([["item:a", source]]);
  const check = (body: string) => checkBody(body, sources);

  it("refuses a figure no cited source gives, in whatever form the source gives it", () => {
    expect(check("About 70% of links are dead [item:a].").invented).toEqual([
      { sentence: expect.stringContaining("70%"), figures: ["70%"] },
    ]);
    for (const said of [
      "Some 50% of links in court opinions stop working [item:a].",
      "A survey counted 1200 broken links [item:a].",
      "Three kinds of links stop working within 10 years [item:a].",
    ])
      expect(check(said).invented, said).toEqual([]);
    expect(
      inventedFigures("It raised 3.5 million.", [{ text: "Sie sammelte 3,5 Mio. Euro." }]),
    ).toEqual([]);
  });

  it("takes a quote from a source's own words only, single, double or as a block", () => {
    for (const body of [
      "One count says “two thirds of links rot” [item:a].",
      "One count says 'two thirds of links rot' [item:a].",
      "> Two thirds of links rot [item:a].",
    ])
      expect(check(body).misquoted.length, body).toBe(1);
    for (const body of [
      "The study says 'keeps the original text available' [item:a].",
      "> Archiving a snapshot of every saved page keeps the original text available [item:a].",
      "A link's rot isn't a page's fault, and the archive's copy stays [item:a].",
    ])
      expect(check(body).misquoted, body).toEqual([]);
  });

  it("marks what it cannot tell, and says nothing where it has no way to know", () => {
    const why = (sentence: string, from = source) => doubt(sentence, [from]);
    expect(why("Archiving keeps the original text of a saved page available.")).toBeNull();
    expect(why("Archiving was first proposed by Brewster in court opinions.")).toBe("name");
    expect(why("Gardeners prune their roses early each spring season.")).toBe("wording");
    // A Dutch text shares few words with a faithful English sentence.
    const dutch = {
      ref,
      text: "De helft van alle links in de uitspraken van de rechtbank is na tien jaar niet meer bereikbaar, en dat is een probleem voor de archieven van het land.",
      about: "",
    };
    expect(why("Links in rulings tend to disappear after a while.", dutch)).toBeNull();
    expect(doubt("Anything at all goes here.", [{ text: "" }])).toBeNull();
    expect(doubtsIn("Gardeners prune their roses early each spring [item:a].", sources)).toEqual([
      expect.objectContaining({ why: "wording" }),
    ]);
  });

  it("finds the passage a sentence rests on, and none for a sentence that only resembles it", () => {
    expect(
      passageOf("Court opinions cite links that stop working in a decade.", source),
    ).toMatchObject({ quote: expect.stringContaining("court opinions"), verbatim: true });
    expect(passageOf("Gardeners prune roses in spring.", source)).toBeNull();
  });
});

describe("sentences to check (decision 1832)", () => {
  it("are on the page and in the list of doubted pages, and reach two upkeep runs", async () => {
    const t = await setUp("doubts");
    const body = `Archiving keeps the original text available [item:${t.itemId}]. Gardeners prune their roses early each spring season [item:${t.itemId}].`;
    const pageId = await t.make("Archives", body);
    const sound = await t.make(
      "Link rot",
      `Links in court opinions stop working [item:${t.itemId}].`,
    );
    const page = await t.page(pageId);
    expect(page.doubts).toEqual([
      { sentence: expect.stringContaining("Gardeners"), why: "wording" },
    ]);
    expect((await t.page(sound)).doubts).toEqual([]);
    expect(page.citations[0]?.passages?.[0]).toMatchObject({
      quote: expect.stringContaining("keeps the original text"),
      verbatim: true,
    });
    const doubted = async () =>
      PageList.parse(await (await call("/pages?doubted=1", { cookie: t.cookie })).json()).pages.map(
        (p) => p.id,
      );
    expect(await doubted()).toEqual([pageId]);
    // A run that was planned and never started used up no look.
    for (let i = 0; i < 3; i++) await planUpkeep(env.DB, t.id, 0);
    expect(await doubted()).toEqual([pageId]);
    for (const look of [1, 2, 3]) {
      const plan = await planUpkeep(env.DB, t.id, 0);
      const prompt = upkeepPrompt(plan, 3);
      if (plan.looked.length) await env.DB.batch(plan.looked);
      expect(prompt.includes("check (little of it is in its sources): “Gardeners"), `${look}`).toBe(
        look < 3,
      );
    }
    expect(await doubted()).toEqual([]);
    expect((await t.page(pageId)).doubts).toEqual([]);
  });

  it("a page is first written with a summary (#1020)", async () => {
    const t = await setUp("no-summary");
    const pageId = await t.make(
      "Archives",
      `Archiving keeps the text available [item:${t.itemId}].`,
    );
    await env.DB.prepare("UPDATE pages SET summary = '', body = '' WHERE id = ?")
      .bind(pageId)
      .run();
    const write = (summary?: string) =>
      t.actions.writeSection({
        pageId,
        heading: "",
        text: `Archiving keeps the text available [item:${t.itemId}].`,
        reason: "test",
        ...(summary ? { summary } : {}),
      });
    expect(await write()).toMatchObject({ error: expect.stringContaining("summary") });
    expect(await write("Keeping copies of pages.")).toMatchObject({ ok: true });
  });
});

describe("what a compile run is given (decisions 1833 and 1834)", () => {
  const taken = (userId: string) =>
    env.DB.prepare("UPDATE encyclopedia_pending SET taken_at = 1 WHERE user_id = ?")
      .bind(userId)
      .run();
  const plan = (userId: string) => planCompile(env.DB, userId, testEnv.VECTORS, 0.2);

  it("says what is new and what a page cites, and starts nothing for an item only moved", async () => {
    const t = await setUp("evidence");
    const { highlight } = await highlightPassage(t.cookie, t.itemId, "keeps the original text");
    const pageId = await t.make(
      "Archives",
      `Archiving keeps the original text available [highlight:${highlight.id}].`,
    );
    await taken(t.id);
    const { highlight: fresh } = await highlightPassage(t.cookie, t.itemId, "Half of all links");
    const first = await plan(t.id);
    const prompt = compilePrompt(first);
    expect(prompt).toContain(`[highlight:${fresh.id}] NEW`);
    expect(prompt).toContain(`[highlight:${highlight.id}] already cited on [page:${pageId}]`);
    expect(prompt.indexOf(fresh.id)).toBeLessThan(prompt.indexOf(`[highlight:${highlight.id}]`));

    // Everything of it on a page, and then marked as read: no model is asked.
    await t.make("Rot", `Half of all links stop working [highlight:${fresh.id}].`);
    await taken(t.id);
    const moved = await call(`/items/${t.itemId}/shelf`, {
      method: "PUT",
      cookie: t.cookie,
      body: JSON.stringify({ shelf: "done" }),
    });
    expect(moved.ok).toBe(true);
    const idle = await plan(t.id);
    expect(idle.pendingIds.length).toBeGreaterThan(0);
    expect([idle.items, idle.pages]).toEqual([[], []]);
  });

  it("gives the highlights no page cites their turn, however many there are", async () => {
    const t = await setUp("many");
    const ids = Array.from({ length: 30 }, (_, i) => `${t.itemId}-h${i}`);
    await env.DB.batch(
      ids.map((id, i) =>
        env.DB.prepare(
          `INSERT INTO highlights (id, user_id, item_id, quote, prefix, suffix, created_at, updated_at)
           VALUES (?, ?, ?, ?, '', '', ?, ?)`,
        ).bind(id, t.id, t.itemId, `Passage number ${i} on links`, i + 1, i + 1),
      ),
    );
    // The newest fifteen are on a page: the next run is given the fifteen before them.
    await t.make(
      "Links",
      ids
        .slice(15)
        .map((id) => `The passage is on links [highlight:${id}].`)
        .join(" "),
    );
    const refs = (await plan(t.id)).items[0]?.evidence
      .filter((e) => e.ref.startsWith("highlight:"))
      .map((e) => e.ref.slice("highlight:".length));
    expect(refs?.sort()).toEqual(ids.slice(0, 15).sort());
  });

  it("finds a page near in meaning that shares no word with the title", async () => {
    const t = await setUp("near");
    const pageId = await t.make(
      "Permanence",
      `Copies keep their text available [item:${t.itemId}].`,
    );
    await env.DB.prepare("DELETE FROM page_citations WHERE page_id = ?").bind(pageId).run();
    const item = vectors.vectors.get(`${t.id}|item:${t.itemId}`);
    expect(item).toBeDefined();
    vectors.vectors.set(`${t.id}|page:${pageId}`, {
      id: `page:${pageId}`,
      namespace: t.id,
      values: (item as { values: number[] }).values,
    });
    expect((await plan(t.id)).pages.map((p) => p.id)).toContain(pageId);
    const without = await planCompile(env.DB, t.id);
    expect(without.pages.map((p) => p.id)).not.toContain(pageId);
  });

  it("is told of a page of nearly the same name before it makes another", async () => {
    const t = await setUp("alike");
    const pageId = await t.make(
      "Spaced repetition systems",
      `Archiving keeps the text available [item:${t.itemId}].`,
    );
    const run = toolsOf(t.id);
    const args = {
      kind: "technology",
      title: "Spaced-repetition system",
      summary: "Review at intervals.",
      body: `Archiving keeps the original text available [item:${t.itemId}].`,
      reason: "test",
    };
    const told = await run("create_page", args);
    expect(told.isError).toBe(true);
    expect(told.text).toContain(`[page:${pageId}]`);
    expect((await run("create_page", { ...args, confirm: true })).isError).toBe(false);
  });
});

describe("reading a page in a run (decision 1835)", () => {
  it("gives the outline, a section with its own sources, or the whole page", async () => {
    const t = await setUp("sections");
    const other = await saveAndProcess(
      t.cookie,
      "https://example.com/other",
      article("Queues", ["Queues hold work until a worker takes it from them, in order."]),
    );
    const long = `Archiving keeps the original text available for readers [item:${t.itemId}]. `;
    const pageId = await t.make(
      "Archives",
      `${long}\n\n## Copies\n\n${long.repeat(40)}\n\n## Queues\n\nQueues hold work until a worker takes it [item:${other}].`,
    );
    const run = toolsOf(t.id);
    const read = async (args: object) =>
      JSON.parse((await run("read_page", { pageId, ...args })).text);
    const outline = await read({});
    expect(outline.body).toBeUndefined();
    expect(outline.sections.map((s: { heading: string }) => s.heading)).toEqual([
      "Copies",
      "Queues",
    ]);
    expect(outline.cites.map((c: { item: string }) => c.item)).toEqual([t.itemId]);
    const section = await read({ section: "queues" });
    expect(section.body).toContain("Queues hold work");
    expect(section.cites).toEqual([
      expect.objectContaining({ item: other, says: expect.stringContaining("Queues hold work") }),
    ]);
    expect((await read({ whole: true })).body).toContain("## Copies");
    const missing = await run("read_page", { pageId, section: "Nothing" });
    expect(missing).toMatchObject({
      isError: true,
      text: expect.stringContaining("Copies | Queues"),
    });
  });

  it("lists the comments a run may answer, and counts the ones with a run of their own", async () => {
    const t = await setUp("whose");
    const pageId = await t.make("Archives", `Archiving keeps the text [item:${t.itemId}].`);
    const comments = new Comments(env.DB, t.id);
    const mine = await comments.create(pageId, { kind: "question", body: "Which text?" });
    const other = await comments.create(pageId, { kind: "question", body: "Whose?" }, "assistant");
    if (mine === "missing" || other === "missing") throw new Error("missing");
    for (const kind of ["compile", "upkeep"] as const) {
      const read = JSON.parse((await toolsOf(t.id, kind)("read_page", { pageId })).text);
      expect(read.openComments.map((c: { id: string }) => c.id)).toEqual([mine.id]);
      expect(read.commentsWaitingForTheirOwnAnswer).toBe(1);
    }
  });

  it("stays within its bound whatever the page cites and links to", async () => {
    const t = await setUp("bound");
    const page = await t.page(
      await t.make("Archives", `Archiving keeps the text available [item:${t.itemId}].`),
    );
    const cite = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
    const ids = Array.from({ length: 200 }, (_, i) => cite(i));
    const body = ids
      .map((id) => `So [item:${id}].`)
      .join(" ")
      .slice(0, 12_000);
    const huge: Page = {
      ...page,
      body,
      citations: ids.map((id) => ({
        ...(page.citations[0] as Page["citations"][number]),
        id,
        itemId: id,
        title: "t".repeat(2_000),
        quote: "q".repeat(50_000),
        passages: [{ quote: "p".repeat(300), verbatim: true }],
      })),
      links: ids.map((id) => ({
        id,
        relation: { key: "part_of", name: "part of" },
        direction: "in",
        page: { id, kind: "concept", title: "l".repeat(2_000) },
        explanation: "e".repeat(2_000),
      })),
      comments: ids.map((id) => ({
        id,
        pageId: page.id,
        kind: "question",
        mark: null,
        quote: "c".repeat(5_000),
        anchored: true,
        start: null,
        end: null,
        author: "owner",
        origin: null,
        state: "open",
        waits: "again",
        messages: [{ id, author: "owner", body: "m".repeat(5_000), revision: null, createdAt: 0 }],
        moves: [],
        createdAt: 0,
        updatedAt: 0,
      })),
    };
    for (const asked of [{}, { whole: true }, { section: "" }])
      expect(JSON.stringify(pageForRun(huge, asked, new Set(), null)).length).toBeLessThan(
        READ_PAGE_CHARS,
      );
  });
});

describe("an upkeep run", () => {
  it("counts a look at a doubt only once the Librarian took the run", async () => {
    const t = await setUp("looks");
    const pageId = await t.make(
      "Archives",
      `Gardeners prune their roses early each spring season [item:${t.itemId}].`,
    );
    const looks = async () =>
      (
        await env.DB.prepare("SELECT doubts FROM page_revisions WHERE page_id = ?")
          .bind(pageId)
          .first<{ doubts: string }>()
      )?.doubts;
    const host = (submit: () => Promise<RunReceipt>) =>
      ({
        env: () => testEnv,
        userId: () => t.id,
        submittedFor: () => null,
        admits: async () => true,
        submit,
      }) as unknown as TaskHost;
    const refused = host(async () => {
      throw new Error("down");
    });
    await expect(upkeep(refused, "u:1")).rejects.toThrow("down");
    expect(JSON.parse((await looks()) ?? "")).toMatchObject([{ looked: 0 }]);
    await upkeep(
      host(async () => ({ runId: "r", status: "submitted" })),
      "u:2",
    );
    expect(JSON.parse((await looks()) ?? "")).toMatchObject([{ looked: 1 }]);
  });
});

describe("a comment is always answered (decision 1836)", () => {
  const librarian = (userId: string) => env.LIBRARIAN.get(env.LIBRARIAN.idFromName(userId));
  const settleAll = async (userId: string) => {
    for (const run of await librarian(userId).runs()) await librarian(userId).settle(run.id);
  };
  const turns = (list: RecordedTurn[]) => faux.setResponses(replay(list));
  const asked = async (name: string) => {
    const t = await setUp(name);
    const pageId = await t.make(
      "Archives",
      `Archiving keeps the text available [item:${t.itemId}].`,
    );
    const comments = new Comments(env.DB, t.id);
    const comment = await comments.create(pageId, { kind: "question", body: "Is this still so?" });
    if (comment === "missing") throw new Error("missing");
    return { ...t, pageId, comments, comment };
  };

  it("by the run's last words when it never used the tool for it", async () => {
    const t = await asked("last-words");
    turns([{ text: "Yes: the survey of court opinions says the same." }]);
    await agentRuntime(testEnv).run(t.id, { kind: "comment", commentId: t.comment.id }, "c:words");
    await settleAll(t.id);
    const after = await t.comments.get(t.comment.id);
    expect(after).toMatchObject({ state: "answered", waits: null });
    expect(after?.messages.at(-1)?.body).toContain("the survey of court opinions");
  });

  it("an hour later when no run started, and by saying so after three", async () => {
    const t = await asked("again");
    const calls: string[] = [];
    const broken = {
      run: async (_user: string, task: { kind: string }) => {
        calls.push(task.kind);
        throw new Error("down");
      },
    } as unknown as ReturnType<typeof agentRuntime>;
    let at = Date.now();
    expect((await t.comments.get(t.comment.id))?.waits).toBe("answering");
    for (let hour = 0; hour < 5; hour++) {
      await askAgain(testEnv, t.id, at, broken);
      at += 3600_000 + 1;
    }
    expect(calls).toEqual(["comment", "comment", "comment"]);
    const after = await t.comments.get(t.comment.id);
    expect(after?.state).toBe("answered");
    expect(after?.messages.at(-1)?.body).toBe(UNANSWERED);
    // The owner's next words begin anew.
    await t.comments.reply(t.comment.id, "Please try again.");
    expect(await t.comments.due(Date.now() + 3600_001)).toEqual([{ id: t.comment.id, tries: 0 }]);
  });

  it("counts a run that began and then failed as one try", async () => {
    const t = await asked("one-try");
    const begun = {
      run: async () => {
        await t.comments.tried(t.comment.id);
        throw new Error("broke after it began");
      },
    } as unknown as ReturnType<typeof agentRuntime>;
    // Asked about an hour ago, so that it is due now.
    await env.DB.prepare("UPDATE page_comments SET updated_at = ? WHERE id = ?")
      .bind(Date.now() - 2 * 3600_000, t.comment.id)
      .run();
    await askAgain(testEnv, t.id, Date.now(), begun);
    const row = await env.DB.prepare("SELECT tries FROM page_comments WHERE id = ?")
      .bind(t.comment.id)
      .first<{ tries: number }>();
    expect(row?.tries).toBe(1);
  });

  it("a day later while fair use holds the Librarian back, and says that it waits", async () => {
    const t = await asked("resting");
    await t.comments.rested(t.comment.id);
    expect((await t.comments.get(t.comment.id))?.waits).toBe("resting");
    expect(await t.comments.due(Date.now() + 2 * 3600_000)).toEqual([]);
    expect(await t.comments.due(Date.now() + 25 * 3600_000)).toHaveLength(1);
  });
});

describe("deleting and restoring in one step (decision 1837)", () => {
  const failing = new Proxy(env.DB, {
    get(target, key) {
      if (key === "batch")
        return async () => {
          throw new Error("D1 is unavailable");
        };
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

  it("leaves the item and its pages as they were when it fails, and does all of it again", async () => {
    const t = await setUp("one-step");
    const pageId = await t.make(
      "Archives",
      `Archiving keeps the text available [item:${t.itemId}].`,
    );
    const before = await t.page(pageId);
    await expect(deleteItem(failing, t.id, t.itemId)).rejects.toThrow("unavailable");
    expect((await call(`/items/${t.itemId}`, { cookie: t.cookie })).status).toBe(200);
    expect(await t.page(pageId)).toEqual(before);
    expect(await deleteItem(env.DB, t.id, t.itemId)).toMatchObject({ id: t.itemId });
    expect((await t.page(pageId)).status).toBe("retired");

    await expect(restoreItem(failing, t.id, t.itemId)).rejects.toThrow("unavailable");
    expect((await t.page(pageId)).status).toBe("retired");
    expect(await restoreItem(env.DB, t.id, t.itemId)).toMatchObject({ id: t.itemId });
    const back = await t.page(pageId);
    expect([back.status, back.body]).toEqual(["active", before.body]);
    expect(await restoreItem(env.DB, t.id, t.itemId)).toBe("not deleted");
  });
});

describe("a page's versions (decision 1839)", () => {
  it("are read with what changed, and put back as a revision that can be undone", async () => {
    const t = await setUp("versions");
    const first = `Archiving keeps the original text available [item:${t.itemId}].`;
    const pageId = await t.make("Archives", first);
    const second = `Links in court opinions stop working [item:${t.itemId}].`;
    done(await t.actions.writeSection({ pageId, heading: "", text: second, reason: "Newer" }));
    const version = PageVersion.parse(await (await t.version(pageId, 2)).json());
    expect(version).toMatchObject({
      body: second,
      reason: "Newer",
      current: true,
      withheld: false,
      added: [second],
      removed: [first],
    });
    expect((await t.version(pageId, 9)).status).toBe(404);
    expect((await call(`/pages/${pageId}/revisions/x`, { cookie: t.cookie })).status).toBe(404);
    expect((await t.putBack(pageId, 2)).status).toBe(409);

    expect((await t.putBack(pageId, 1)).status).toBe(200);
    const back = await t.page(pageId);
    expect([back.body, back.revision, back.revisions[0]?.cause]).toEqual([first, 3, "restore"]);
    const undo = await call(`/activity/${back.revisions[0]?.activityId}/undo`, {
      method: "POST",
      cookie: t.cookie,
    });
    expect(undo.status).toBe(200);
    expect((await t.page(pageId)).body).toBe(second);
  });

  it("say nothing that rested on what was deleted since", async () => {
    const t = await setUp("withheld");
    const other = await saveAndProcess(
      t.cookie,
      "https://example.com/gone",
      article("Queues", ["Queues hold work until a worker takes it from them, in order."]),
    );
    const kept = `Archiving keeps the original text available [item:${t.itemId}].`;
    const pageId = await t.make("Archives", `${kept} Queues hold work [item:${other}].`);
    expect((await call(`/items/${other}`, { method: "DELETE", cookie: t.cookie })).ok).toBe(true);
    const version = PageVersion.parse(await (await t.version(pageId, 1)).json());
    expect(version).toMatchObject({ body: kept, withheld: true });
    expect(JSON.stringify(version)).not.toContain(other);
    expect(JSON.stringify(version)).not.toContain("Queues hold");
    // What is left of it is what the page says now.
    expect((await t.putBack(pageId, 1)).status).toBe(409);
  });
});

describe("a Topic's page is an overview (decision 1594)", () => {
  async function topicPage(userId: string, actions: EncyclopediaActions, name: string) {
    const topicId = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO topics (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, 1, 1)",
    )
      .bind(topicId, userId, name)
      .run();
    await planCompile(env.DB, userId);
    const page = await env.DB.prepare("SELECT id FROM pages WHERE user_id = ? AND topic_id = ?")
      .bind(userId, topicId)
      .first<{ id: string }>();
    const pageId = page?.id ?? "";
    return {
      pageId,
      write: (text: string, heading = "") =>
        actions.writeSection({
          pageId,
          heading,
          text,
          summary: `What ${name} is.`,
          reason: "test",
        }),
    };
  }

  /** Cited text of this length at least, no sentence twice. */
  const long = (itemId: string, chars: number) => {
    const out: string[] = [];
    for (let i = 0; out.join(" ").length < chars; i++)
      out.push(
        `Archiving a snapshot keeps the original text for readers of kind ${"abcdefghijklmnopqrstuvwxyz"[i % 26]}${"abcdefghijklmnopqrstuvwxyz"[Math.floor(i / 26)]} [item:${itemId}].`,
      );
    return out.join(" ");
  };

  it("is not given a sentence that stands on another page", async () => {
    const { id, itemId, actions, make } = await setUp("topic-repeats");
    const said = `Half of all links cited in court opinions stop working within a decade [item:${itemId}].`;
    const law = await topicPage(id, actions, "Law");
    const web = await topicPage(id, actions, "The web");
    done(await law.write(said));
    expect(await web.write(said)).toMatchObject({
      error: expect.stringContaining("already stands on the page “Law”"),
    });
    done(await web.write(`Links on the web stop working over time [item:${itemId}].`));
    // A subject's page takes the sentence from its Topic's, which may be written on meanwhile.
    await make("Link rot", said);
    done(await law.write(`Court opinions cite links [item:${itemId}].`, "Citations"));
  });

  it("keeps no sentence of a part split off it", async () => {
    const { id, itemId, actions } = await setUp("topic-splits");
    const topic = await topicPage(id, actions, "Archiving");
    const said = `Archiving a snapshot of every saved page keeps the original text available [item:${itemId}].`;
    const lead = `Archiving keeps what a page said [item:${itemId}].`;
    done(await topic.write(`${lead} ${said}`));
    const split = (body: string) =>
      actions.splitPage({
        pageId: topic.pageId,
        body,
        parts: [{ kind: "concept", title: "Snapshot", summary: "A saved copy.", body: said }],
        reason: "test",
      });
    expect(await split(`${lead} ${said}`)).toMatchObject({
      error: expect.stringContaining("already stands on the page “Snapshot”"),
    });
    done(await split(lead));
  });

  it("is turned into one by upkeep, two a run, and by a compile that touches it", async () => {
    const { id, cookie, itemId, actions } = await setUp("topic-long");
    for (const name of ["One", "Two", "Three"]) {
      const topic = await topicPage(id, actions, name);
      done(await topic.write(long(itemId, 3_100).replaceAll("readers", `${name} readers`)));
    }
    const short = await topicPage(id, actions, "Short");
    done(await short.write(`Links stop working [item:${itemId}].`));
    const plan = await planUpkeep(env.DB, id, 0);
    expect(plan.pages.filter((p) => p.overgrown)).toHaveLength(2);
    expect(plan.pages.find((p) => p.id === short.pageId)?.overgrown).toBe(false);
    const told = (prompt: string) => prompt.split("longer than an overview").length - 1;
    expect(told(upkeepPrompt(plan, 2))).toBe(2);

    const pages = await env.DB.prepare("SELECT * FROM pages WHERE user_id = ? AND kind = 'topic'")
      .bind(id)
      .all();
    const prompt = compilePrompt({
      pendingIds: [],
      items: [],
      pages: pages.results as never,
      rewrite: [],
      rewriteReasons: {},
    });
    expect(told(prompt)).toBe(1);
    expect(prompt).toContain("A Topic page is an overview, under 3,000 characters");
    expect(prompt).toContain("even from one source");
    // What was saved is a stranger's words: it stands in the prompt as material (decision 1812).
    await highlightPassage(cookie, itemId, TEXT[1] ?? "");
    const taken = compilePrompt(await planCompile(env.DB, id));
    const inside = taken.slice(taken.indexOf("<material"), taken.indexOf("</material>"));
    expect(inside).toContain("Archiving a snapshot of every saved page");
  });
});
