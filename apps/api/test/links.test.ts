import { env } from "cloudflare:test";
import { LinkList, RelationType } from "@library/schema";
import { beforeEach, describe, expect, it } from "vitest";
import { EncyclopediaActions } from "../src/encyclopedia/actions";
import { resolveSources } from "../src/publicist";
import { newId } from "../src/util";
import { call, createUser, drainQueue, queued, resetModels } from "./helpers";
import { article, clearQueue, highlightPassage, saveAndProcess } from "./intelligence";
import type { FakeGateway } from "./models";

const FIRST = article("Link rot", [
  "Half of the links cited in court opinions no longer work, which is why archiving a snapshot of every saved page matters.",
  "Other material in this article is about something else entirely, namely gardening and tomatoes.",
]);
const SECOND = article("Web archives", [
  "Many links no longer work, and archiving a snapshot of every saved page is the only reliable defence.",
  "A second paragraph that talks about bicycles, which have nothing to do with archives.",
]);
const Q1 =
  "Half of the links cited in court opinions no longer work, which is why archiving a snapshot of every saved page matters.";
const Q2 =
  "Many links no longer work, and archiving a snapshot of every saved page is the only reliable defence.";

let gateway: FakeGateway;
beforeEach(() => {
  gateway = resetModels();
  clearQueue();
});

async function linksOf(cookie: string, highlightId: string) {
  return LinkList.parse(await (await call(`/highlights/${highlightId}/links`, { cookie })).json())
    .links;
}

describe("the relationship catalogue", () => {
  it("is data, seeded with the starter types, the Encyclopedia's part_of and made_by included", async () => {
    const { cookie } = await createUser();
    const body = (await (await call("/relation-types", { cookie })).json()) as {
      relationTypes: unknown[];
    };
    const types = body.relationTypes.map((t) => RelationType.parse(t));
    expect(types.map((t) => t.key)).toEqual([
      "contradicts",
      "example_of",
      "extends",
      "implements",
      "made_by",
      "part_of",
      "supports",
    ]);
    expect(types.every((t) => t.addedBy === "seed" && t.status === "active" && t.definition)).toBe(
      true,
    );
    const { results } = await env.DB.prepare(
      // `links_to` is the capture link's type (decision 198), not part of the catalogue.
      "SELECT COUNT(*) AS n FROM relation_types WHERE added_by = 'seed' AND key <> 'links_to'",
    ).all<{ n: number }>();
    expect(results[0]?.n).toBe(7);
  });
});

describe("typed links", () => {
  it("links a new highlight to a related one with a type, an explanation and evidence quotes", async () => {
    const { cookie } = await createUser();
    const first = await saveAndProcess(cookie, "https://example.com/link-rot", FIRST);
    const second = await saveAndProcess(cookie, "https://example.com/archives", SECOND);
    await highlightPassage(cookie, first, Q1);
    gateway.answers.relation_ = {
      choice: "supports",
      confidence: 0.92,
      probabilities: { supports: 0.92 },
    };
    const { highlight } = await highlightPassage(cookie, second, Q2);

    const links = await linksOf(cookie, highlight.id);
    const toHighlight = links.find((l) => l.target.type === "highlight");
    expect(toHighlight).toMatchObject({
      source: { type: "highlight", id: highlight.id, itemId: second },
      target: { type: "highlight", itemId: first, quote: Q1 },
      relation: { key: "supports", name: "supports" },
      decidedBy: "decision",
      dismissed: false,
    });
    expect(toHighlight?.explanation).toMatch(/^[^.]+\.$/); // one sentence
    // Evidence quotes are real excerpts of both passages.
    expect(Q2).toContain(toHighlight?.evidence.source);
    expect(Q1).toContain(toHighlight?.evidence.target);
    // The decision model made the call: nothing escalated to the generative alias.
    expect(
      gateway
        .callsFor("relate")
        .filter((c) => JSON.stringify(c.body).includes("bounded questions")),
    ).toHaveLength(0);
  });

  it('never offers a passage from an item marked "do not process" as a link candidate (#244)', async () => {
    const { cookie } = await createUser();
    const first = await saveAndProcess(cookie, "https://example.com/link-rot", FIRST);
    const second = await saveAndProcess(cookie, "https://example.com/archives", SECOND);
    await highlightPassage(cookie, first, Q1);
    await env.DB.prepare("UPDATE items SET do_not_process = 1 WHERE id = ?").bind(first).run();
    gateway.answers.relation_ = {
      choice: "supports",
      confidence: 0.92,
      probabilities: { supports: 0.92 },
    };
    gateway.calls.length = 0;
    const { highlight } = await highlightPassage(cookie, second, Q2);
    expect(JSON.stringify(gateway.calls.map((c) => c.body))).not.toContain(Q1.slice(0, 40));
    expect(
      (await linksOf(cookie, highlight.id)).filter((l) => l.target.type === "highlight"),
    ).toEqual([]);
  });

  it("looks only at what the embedding model's own floor lets through (#1041)", async () => {
    const { cookie } = await createUser();
    // Four of ten words in common: nearer than 0.35, and not as near as search asks.
    const near = "alpha bravo charlie delta echo foxtrot golf hotel india juliet";
    const far = "alpha bravo charlie delta kilo lima mike november oscar papa";
    const first = await saveAndProcess(
      cookie,
      "https://example.com/first",
      article("Quebec", [near, "Romeo sierra tango uniform victor whiskey xray yankee zulu."]),
    );
    const second = await saveAndProcess(
      cookie,
      "https://example.com/second",
      article("Zebra", [far, "Entirely different matters fill the second paragraph here."]),
    );
    await highlightPassage(cookie, first, near);
    gateway.calls.length = 0;
    await highlightPassage(cookie, second, far);
    expect(gateway.callsFor("embed").length).toBeGreaterThan(0);
    expect(JSON.stringify(gateway.callsFor("decide"))).not.toContain("related_0");
  });

  it("escalates an uncertain relation decision to the relate alias", async () => {
    const { cookie } = await createUser();
    const first = await saveAndProcess(cookie, "https://example.com/link-rot", FIRST);
    const second = await saveAndProcess(cookie, "https://example.com/archives", SECOND);
    await highlightPassage(cookie, first, Q1);
    gateway.answers.related_ = { noul: 0.6 }; // below the threshold
    const { highlight } = await highlightPassage(cookie, second, Q2);
    const escalations = gateway
      .callsFor("relate")
      .filter((c) => JSON.stringify(c.body).includes("bounded questions"));
    expect(escalations.length).toBeGreaterThan(0);
    const links = await linksOf(cookie, highlight.id);
    expect(links.length).toBeGreaterThan(0);
    expect(links.every((l) => l.decidedBy === "generative")).toBe(true);
  });

  it("creates no link when the cascade says the passages are unrelated", async () => {
    const { cookie } = await createUser();
    const first = await saveAndProcess(cookie, "https://example.com/link-rot", FIRST);
    const second = await saveAndProcess(cookie, "https://example.com/archives", SECOND);
    await highlightPassage(cookie, first, Q1);
    gateway.answers.related_ = { noul: 0.02 };
    const { highlight } = await highlightPassage(cookie, second, Q2);
    expect(await linksOf(cookie, highlight.id)).toEqual([]);
  });

  it("lets the owner dismiss a link, which is then not proposed again", async () => {
    const { id: userId, cookie } = await createUser();
    const first = await saveAndProcess(cookie, "https://example.com/link-rot", FIRST);
    const second = await saveAndProcess(cookie, "https://example.com/archives", SECOND);
    await highlightPassage(cookie, first, Q1);
    const { highlight } = await highlightPassage(cookie, second, Q2);
    const [link] = await linksOf(cookie, highlight.id);
    if (!link) throw new Error("no link");

    const dismissed = await call(`/links/${link.id}`, {
      method: "PATCH",
      cookie,
      body: JSON.stringify({ dismissed: true }),
    });
    expect(dismissed.status).toBe(204);
    expect((await linksOf(cookie, highlight.id)).map((l) => l.id)).not.toContain(link.id);
    const itemLinks = LinkList.parse(
      await (await call(`/items/${second}/links`, { cookie })).json(),
    );
    expect(itemLinks.links.map((l) => l.id)).not.toContain(link.id);

    // Running the connect stage again does not bring the dismissed link back.
    await env.DB.prepare(
      "UPDATE jobs SET status = 'queued' WHERE stage = 'connect' AND target_id = ?",
    )
      .bind(highlight.id)
      .run();
    queued.push({ stage: "connect", userId, itemId: second, highlightId: highlight.id });
    await drainQueue();
    const { results } = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM links WHERE source_id = ? AND target_type = ? AND target_id = ?",
    )
      .bind(highlight.id, link.target.type, link.target.id)
      .all<{ n: number }>();
    expect(results[0]?.n).toBe(1);
  });
});

describe("an item with many highlights (#254)", () => {
  it("lists its links, resolves its sources and deletes, past D1's 100 parameters", async () => {
    const { id: userId, cookie } = await createUser();
    const id = await saveAndProcess(cookie, "https://example.com/many", FIRST);
    const other = await saveAndProcess(cookie, "https://example.com/other", SECOND);
    const at = Date.now();
    const ids = Array.from({ length: 120 }, (_, n) => `many-${userId}-${n}`);
    await env.DB.batch(
      ids.map((hid, n) =>
        env.DB.prepare(
          `INSERT INTO highlights (id, user_id, item_id, quote, prefix, suffix, created_at, updated_at)
           VALUES (?, ?, ?, ?, '', '', ?, ?)`,
        ).bind(hid, userId, id, `passage ${n}`, at, at),
      ),
    );
    // A link from the last highlight comes back among the item's links.
    const late = ids.at(-1) as string;
    const relation = await env.DB.prepare(
      "SELECT id FROM relation_types WHERE user_id IS NULL AND key <> 'links_to' LIMIT 1",
    ).first<{ id: string }>();
    await env.DB.prepare(
      `INSERT INTO links (id, user_id, source_type, source_id, target_type, target_id, relation_type_id, explanation, evidence, confidence, decided_by, created_at, updated_at)
       VALUES (?, ?, 'highlight', ?, 'item', ?, ?, 'Both are about archives.', '{"source":"a","target":"b"}', 0.9, 'decision', ?, ?)`,
    )
      .bind(newId(), userId, late, other, relation?.id, at, at)
      .run();
    const links = await call(`/items/${id}/links`, { cookie });
    expect(links.status).toBe(200);
    const listed = LinkList.parse(await links.json());
    expect(listed.links.map((l) => l.source.id)).toContain(late);

    // The Publicist's sources resolve past 100 ids.
    const found = await resolveSources(
      env.DB,
      userId,
      ids.map((hid) => ({ type: "highlight" as const, id: hid })),
    );
    expect(found.size).toBe(120);

    // A page citing the last highlight is revised without it when the item is deleted.
    const page = await new EncyclopediaActions(env.DB, userId).createPage({
      kind: "concept",
      title: "Archives",
      summary: "On archives.",
      body: `Archives keep pages [highlight:${late}]. Links rot [item:${other}].`,
      reason: "test",
    });
    if ("error" in page) throw new Error(page.error);
    expect((await call(`/items/${id}`, { method: "DELETE", cookie })).status).toBe(204);
    const body = await env.DB.prepare("SELECT body FROM pages WHERE id = ?")
      .bind(page.pageId)
      .first<{ body: string }>();
    expect(body?.body).not.toContain(late);
  });
});
