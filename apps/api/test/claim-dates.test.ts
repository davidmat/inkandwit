/**
 * Milestone 17 (decision 327): time-aware claims. An item keeps the day its page says it was
 * published; every citation on a page says when what it cites was true; compile runs see each
 * source's day; upkeep is told which pages rest on sources over a year apart.
 */
import { env } from "cloudflare:test";
import { Item, Page } from "@library/schema";
import { describe, expect, it } from "vitest";
import { EncyclopediaActions } from "../src/encyclopedia/actions";
import {
  type CompilePlan,
  compilePrompt,
  planUpkeep,
  upkeepPrompt,
} from "../src/encyclopedia/compile";
import { asOfLabel, asOfOf, spread } from "../src/encyclopedia/dates";
import { call, createUser } from "./helpers";
import { saveAndProcess } from "./intelligence";

const paragraphs = [
  "Raft elects a leader that orders every write to the replicated log.",
  "A follower that hears nothing from the leader starts an election after a random timeout.",
  "Joint consensus lets a cluster change its members without losing availability.",
];
const dated = (title: string, published: string | null) =>
  `<!doctype html><html lang="en"><head><title>${title}</title>${
    published ? `<meta property="article:published_time" content="${published}">` : ""
  }</head><body><article><h1>${title}</h1>${paragraphs.map((p) => `<p>${p}</p>`).join("")}</article></body></html>`;

async function json<T>(path: string, cookie: string, parse: { parse(v: unknown): T }) {
  const response = await call(path, { cookie });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return parse.parse(await response.json());
}

describe("time-aware claims", () => {
  it("keeps the day an item was published, and dates every citation", async () => {
    const { id: userId, cookie } = await createUser();
    const old = await saveAndProcess(
      cookie,
      "https://example.com/raft-2021",
      dated("Raft in 2021", "2021-05-04T10:00:00Z"),
    );
    const undated = await saveAndProcess(
      cookie,
      "https://example.com/raft-undated",
      dated("Raft, undated", null),
    );
    const recent = await saveAndProcess(
      cookie,
      "https://example.com/raft-2025",
      dated("Raft in 2025", "2025-06-01T10:00:00Z"),
    );
    expect((await json(`/items/${old}`, cookie, Item)).publishedOn).toBe("2021-05-04");
    expect((await json(`/items/${undated}`, cookie, Item)).publishedOn).toBeNull();

    const created = await new EncyclopediaActions(env.DB, userId).createPage({
      kind: "concept",
      title: "Raft",
      summary: "An overview of Raft.",
      body: `Raft elects a leader that orders every write [item:${old}]. A follower starts an election after a random timeout [item:${undated}]. Most clusters run five servers [item:${recent}].`,
      reason: "test",
    });
    if ("error" in created) throw new Error(created.error);
    // A saved day says nothing about when a claim was true, so it does not count toward the spread.
    const undatedOnly = await new EncyclopediaActions(env.DB, userId).createPage({
      kind: "concept",
      title: "Raft elections",
      summary: "How Raft elects a leader.",
      body: `Raft elects a leader that orders every write [item:${old}]. A follower starts an election after a random timeout [item:${undated}].`,
      reason: "test",
    });
    if ("error" in undatedOnly) throw new Error(undatedOnly.error);
    const page = await json(`/pages/${created.pageId}`, cookie, Page);
    const today = new Date().toISOString().slice(0, 10);
    expect(page.citations.find((c) => c.id === old)?.asOf).toEqual({
      day: "2021-05-04",
      basis: "published",
    });
    expect(page.citations.find((c) => c.id === undated)?.asOf).toEqual({
      day: today,
      basis: "saved",
    });

    // Upkeep is told the page rests on sources years apart.
    const plan = await planUpkeep(env.DB, userId, 0);
    const checked = plan.pages.find((p) => p.id === created.pageId);
    expect(checked?.dated).toEqual({ oldest: "2021-05-04", newest: "2025-06-01" });
    expect(upkeepPrompt(plan, 3)).toContain(
      "its sources run from 2021-05-04 to 2025-06-01: check for claims a newer source supersedes",
    );
    expect(plan.pages.find((p) => p.id === undatedOnly.pageId)?.dated).toBeNull();
  });

  it("shows each source's day to compile runs, and says how to date a claim", () => {
    const plan: CompilePlan = {
      pendingIds: [],
      rewrite: [],
      rewriteReasons: {},
      pages: [],
      items: [
        {
          id: "i1",
          title: "Raft in 2021",
          shelf: "done",
          progress: "finished",
          asOf: { day: "2021-05-04", basis: "published" },
          reason: "saved",
          topics: [],
          sourcePageId: null,
          evidence: [
            {
              ref: "item:i1",
              weight: 1,
              label: "the item",
              text: "Raft elects a leader.",
              pages: [],
            },
          ],
        },
      ],
    };
    const prompt = compilePrompt(plan);
    expect(prompt).toContain(
      "[item:i1] “Raft in 2021” (saved; read: full weight; published 2021-05-04)",
    );
    expect(prompt).toContain('"As of March 2025, ...".');
    // A saved day is only when the owner kept the source, so compile runs are not shown it.
    const [first] = plan.items;
    if (!first) throw new Error("no item");
    const saved = { ...first, asOf: { day: "2026-01-02", basis: "saved" as const } };
    expect(compilePrompt({ ...plan, items: [saved] })).toContain(
      "[item:i1] “Raft in 2021” (saved; read: full weight)",
    );
  });

  it("labels days by where they come from", () => {
    expect(asOfLabel(asOfOf({ publishedOn: "2024-02-01", savedAt: 0 }))).toBe(
      "published 2024-02-01",
    );
    expect(asOfLabel(asOfOf({ publishedOn: null, savedAt: Date.UTC(2026, 0, 2) }))).toBe(
      "date unknown",
    );
    expect(
      asOfLabel(asOfOf({ publishedOn: "2024-02-01", savedAt: 0, notedAt: Date.UTC(2026, 5, 1) })),
    ).toBe("the owner wrote it 2026-06-01");
    expect(asOfLabel(null)).toBe("date unknown");
    expect(spread(["2025-01-01", null, "2023-01-01"])).toEqual({
      oldest: "2023-01-01",
      newest: "2025-01-01",
      days: 731,
    });
    expect(spread([null])).toBeNull();
  });
});
