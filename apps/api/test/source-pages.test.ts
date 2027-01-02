/** A source page is built from a model's words and must pass its own check (#1033). */
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { backfillSourcePages, citeEach, sourcePageBody } from "../src/encyclopedia/sources";
import { sentencesOf } from "../src/encyclopedia/text";
import { createUser, resetModels } from "./helpers";
import { article, clearQueue, saveAndProcess } from "./intelligence";
import type { FakeGateway } from "./models";

const PAGE = article("Keeping what you read", [
  "Saving a page should take one click and ask nothing, because any question at save time means fewer saves.",
  "A snapshot of the page as the reader saw it protects against link rot.",
]);

let gateway: FakeGateway;
beforeEach(() => {
  gateway = resetModels();
  clearQueue();
});

const bodyOf = async (id: string) =>
  (
    await env.DB.prepare("SELECT body FROM pages WHERE item_id = ? AND kind = 'source'")
      .bind(id)
      .first<{ body: string }>()
  )?.body ?? "";

/** The sentences of a body that carry no citation, as its check finds them. */
const uncited = (body: string) =>
  sentencesOf(body)
    .filter((s) => !s.refs.length)
    .map((s) => s.text);

describe("the body of a source page", () => {
  it("cites whole sentences, and ends none at an initial", () => {
    expect(citeEach("A.B. Dick coined it in 1887. It spread.", "[item:x]")).toBe(
      "A.B. Dick coined it in 1887. [item:x] It spread. [item:x]",
    );
  });

  it("passes its check whatever a summary holds", () => {
    // Pieces a model has written or may write, put together at random from a fixed seed.
    const pieces = [
      "*Ink* goes through.",
      "**A bold claim.** ",
      "_Italics_ open this one.",
      "A.B. Dick coined it in 1887.",
      "It spread!",
      "“Nobody asked,” she said.",
      "(In brackets.)",
      "Was it No. 1?",
      "the U.S. Army bought two",
      "1. First of all",
      "- a list",
      "# A heading",
      "> a quotation",
      "---",
      "\n",
      "\n\n",
      "[item:other]",
      "[figure:abc]",
      "`code.Runs()` Then stops.",
      "***",
      "Ça marche… Élan vital.",
      "«Oui.» Non.",
      "e.g. This one",
      "印刷機です。次の文。",
      "a_b_c * d * E. F",
      "...",
    ];
    let seed = 7;
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * n);
    };
    const line = () =>
      Array.from({ length: 1 + random(5) }, () => pieces[random(pieces.length)]).join(
        random(3) ? " " : "",
      );
    for (let i = 0; i < 3_000; i++) {
      const summary = line();
      const points = Array.from({ length: random(4) }, line);
      const body = sourcePageBody("x", summary, points);
      expect(uncited(body), JSON.stringify({ summary, points })).toEqual([]);
    }
  });

  it("is written for a summary with emphasis and a key point of two lines", async () => {
    const { cookie } = await createUser();
    gateway.renditions = {
      ...gateway.renditions,
      summary: "Saving is *one click*. *Snapshots* keep the original.",
      keyPoints: ["Two lines\nIn one point", "**Bold** start"],
    };
    const id = await saveAndProcess(cookie, "https://example.com/marks", PAGE);
    const body = await bodyOf(id);
    expect(body).toContain("Snapshots keep the original.");
    expect(body).toContain("- Two lines In one point");
    expect(body).not.toContain("*");
  });
});

describe("the source pages that wait", () => {
  it("are written though one of them cannot be", async () => {
    const { id: userId, cookie } = await createUser();
    const first = await saveAndProcess(cookie, "https://example.com/first", PAGE);
    const second = await saveAndProcess(cookie, "https://example.com/second", PAGE);
    await env.DB.batch([
      env.DB.prepare("UPDATE pages SET revision = 0, body = '' WHERE user_id = ?").bind(userId),
      env.DB.prepare(
        "DELETE FROM page_revisions WHERE page_id IN (SELECT id FROM pages WHERE user_id = ?)",
      ).bind(userId),
      env.DB.prepare(
        "UPDATE renditions SET data = '{broken' WHERE item_id = ? AND kind = 'summary'",
      ).bind(first),
    ]);
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    // The test files share the database, and a batch is a hundred: the pages of other tests that
    // wait too are set aside, or these two may not be in it.
    const others = (from: number, to: number) =>
      env.DB.prepare(
        "UPDATE pages SET revision = ? WHERE kind = 'source' AND revision = ? AND user_id <> ?",
      )
        .bind(to, from, userId)
        .run();
    await others(0, -1);
    try {
      await backfillSourcePages(env.DB);
    } finally {
      await others(-1, 0);
    }
    expect(said).toHaveBeenCalled();
    said.mockRestore();
    expect(await bodyOf(first)).toBe("");
    expect(await bodyOf(second)).toContain(`[item:${second}]`);
    // Left as it should be for the tests that share the database.
    await env.DB.prepare(
      `UPDATE renditions SET data = '"Right again."' WHERE item_id = ? AND kind = 'summary'`,
    )
      .bind(first)
      .run();
  });
});
