/**
 * Undoing one change to a page (decision 1591): it takes back that change and no later one, it is
 * a revision of its own, and nothing that rested on a deleted source comes back with it.
 */
import { env } from "cloudflare:test";
import { Page, UNDO_REFUSED } from "@library/schema";
import { beforeEach, describe, expect, it } from "vitest";
import { EncyclopediaActions } from "../src/encyclopedia/actions";
import { call, createUser, resetModels } from "./helpers";
import { article, saveAndProcess } from "./intelligence";

beforeEach(() => {
  resetModels();
});

async function setUp() {
  const { id, cookie } = await createUser();
  const save = (path: string, text: string) =>
    saveAndProcess(cookie, `https://example.com/${path}`, article(path, [text]));
  const queues = await save("queues", "Queues hold work until a worker takes it from them.");
  const brokers = await save("brokers", "Brokers keep messages on disk for a week by default.");
  const actions = new EncyclopediaActions(env.DB, id);
  const done = <T extends object>(result: T | { error: string }) => {
    if ("error" in result) throw new Error(result.error);
    return result as Exclude<T, { error: string }>;
  };
  const first = `Queues hold work [item:${queues}].`;
  const made = done(
    await actions.createPage({
      kind: "concept",
      title: "Queues",
      summary: "Where work waits.",
      body: first,
      reason: "test",
    }),
  );
  const write = async (text: string, heading = "") =>
    done(await actions.writeSection({ pageId: made.pageId, heading, text, reason: "test" }));
  return {
    id,
    cookie,
    queues,
    brokers,
    actions,
    done,
    first,
    pageId: made.pageId,
    write,
    page: async () => Page.parse(await (await call(`/pages/${made.pageId}`, { cookie })).json()),
    undo: (activityId: string) => call(`/activity/${activityId}/undo`, { method: "POST", cookie }),
    remove: async (itemId: string) => {
      const response = await call(`/items/${itemId}`, { method: "DELETE", cookie });
      expect(response.ok).toBe(true);
    },
  };
}

describe("undoing a change to a page", () => {
  it("leaves a page alone that was written again since, and says why", async () => {
    const t = await setUp();
    const a = await t.write(`Brokers keep messages [item:${t.brokers}].`, "Brokers");
    const b = await t.write(`Workers take work [item:${t.queues}].`, "Workers");
    const before = await t.page();

    const refused = await t.undo(a.activityId);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: UNDO_REFUSED.revised });
    expect(await t.page()).toEqual(before);

    // The newest first, then the one before it: each puts back what its change replaced.
    expect((await t.undo(b.activityId)).status).toBe(200);
    const without = await t.page();
    expect(without.body).not.toContain("Workers");
    expect(without.body).toContain("Brokers keep messages");
    expect(without.revision).toBe(before.revision + 1);
    expect(without.revisions.map((r) => r.cause).slice(0, 2)).toEqual(["restore", "compile"]);
    // A change taken back says so, and the one before it is the next to offer (#931).
    expect(without.revisions.slice(1, 3).map((r) => r.undone)).toEqual([true, false]);
    expect(without.citations.map((c) => c.id).sort()).toEqual([t.queues, t.brokers].sort());
    expect((await t.undo(a.activityId)).status).toBe(200);
    expect((await t.page()).body).toBe(t.first);
    expect((await t.undo(a.activityId)).status).toBe(409);
  });

  it("does not bring back a retired page over a later change, nor a change to one retired since", async () => {
    const t = await setUp();
    const a = await t.write(`Workers take work [item:${t.queues}].`, "Workers");
    const retired = t.done(await t.actions.retirePage(t.pageId, "test"));
    expect((await t.undo(a.activityId)).status).toBe(409);
    expect((await t.page()).status).toBe("retired");
    expect((await t.undo(retired.activityId)).status).toBe(200);
    expect((await t.page()).status).toBe("active");
    expect((await t.undo(a.activityId)).status).toBe(200);
  });

  it("keeps a split whose part was written in since", async () => {
    const t = await setUp();
    const split = t.done(
      await t.actions.splitPage({
        pageId: t.pageId,
        body: t.first,
        parts: [
          {
            kind: "concept",
            title: "Brokers",
            summary: "What keeps messages.",
            body: `Brokers keep messages [item:${t.brokers}].`,
          },
        ],
        reason: "test",
      }),
    );
    const part = split.alsoWrote?.[0] ?? "";
    t.done(
      await t.actions.writeSection({
        pageId: part,
        heading: "Disk",
        text: `They keep them on disk [item:${t.brokers}].`,
        reason: "test",
      }),
    );
    expect((await t.undo(split.activityId)).status).toBe(409);
    expect((await call(`/pages/${part}`, { cookie: t.cookie })).status).toBe(200);
  });

  for (const forGood of [false, true])
    it(`brings back no sentence of an item deleted ${forGood ? "for good" : "since"}`, async () => {
      const t = await setUp();
      await t.write(`${t.first} Brokers keep messages [item:${t.brokers}].`);
      // The page stops citing the brokers by itself, so deleting them does not revise it.
      const a = await t.write(`Queues hold work until it is taken [item:${t.queues}].`);
      await t.remove(t.brokers);
      if (forGood)
        expect(
          (
            await call(`/items/${t.brokers}?permanently=true`, {
              method: "DELETE",
              cookie: t.cookie,
            })
          ).ok,
        ).toBe(true);
      expect((await t.undo(a.activityId)).status).toBe(200);
      const page = await t.page();
      expect(page.body).toBe(t.first);
      expect(page.citations.map((c) => c.id)).toEqual([t.queues]);
    });

  it("refuses when all it would bring back rests on what was deleted", async () => {
    const t = await setUp();
    await t.write(`Brokers keep messages [item:${t.brokers}].`);
    const a = await t.write(t.first);
    await t.remove(t.brokers);
    const refused = await t.undo(a.activityId);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: UNDO_REFUSED.unsourced });
    expect((await t.page()).body).toBe(t.first);
  });
});
