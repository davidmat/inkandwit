/**
 * How long everything is kept, and the step that enforces it (milestone 20, criteria 1 to 5;
 * docs/retention.md). The test files share one database, so a test here never runs the step at a
 * later time: it dates its own rows back and runs the step now.
 */
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { Activities } from "../src/activity";
import { Highlights } from "../src/highlights";
import { runJob } from "../src/jobs";
import {
  DELETED_DAYS,
  ERASABLE,
  EVENT_DAYS,
  forgetXPosts,
  HISTORY_DAYS,
  KEPT,
  LEDGER_DAYS,
  retentionPage,
  runRetention,
  X_UNHELD_DAYS,
} from "../src/retention";
import { LEAVING } from "../src/store/places";
import { libraryOf } from "../src/store/remote";
import { newId } from "../src/util";
import { call, createUser, resetModels, testEnv, vectors } from "./helpers";
import { clearQueue } from "./intelligence";
import { CANARY, everythingOf, seed } from "./isolation-seed";
import { emptyStore, moveToStore } from "./store-copy";

const PAGE_TEXT = Object.values(
  import.meta.glob("../../../docs/retention.md", { query: "?raw", import: "default", eager: true }),
)[0] as string;

const DAY = 86_400_000;
const ago = (days: number) => Date.now() - days * DAY;

beforeEach(() => {
  resetModels();
  clearQueue();
});

async function member(name = "Alice") {
  const user = await createUser(name);
  return { ...user, library: await seed(user) };
}

const count = async (sql: string, ...values: unknown[]) =>
  (
    await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${sql}`)
      .bind(...values)
      .first<{ n: number }>()
  )?.n;

/** Dates back everything this member deleted, as if it were done `days` ago. */
async function deletedLongAgo(userId: string, days = DELETED_DAYS + 1) {
  const at = ago(days);
  for (const table of new Set(ERASABLE.map((kind) => kind.table)))
    if (table !== "activities" && table !== "page_revisions")
      await env.DB.prepare(
        `UPDATE ${table} SET deleted_at = ? WHERE user_id = ? AND deleted_at IS NOT NULL`,
      )
        .bind(at, userId)
        .run();
}

describe("a period for every kind of data", () => {
  it("names every table of the database, and no other", async () => {
    const { results } = await env.DB.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
         AND name NOT LIKE '_cf_%' AND name NOT LIKE 'd1_%' AND name NOT LIKE 'search_index_%'`,
    ).all<{ name: string }>();
    expect([...Object.keys(KEPT), ...LEAVING].sort()).toEqual(
      results.map((row) => row.name).sort(),
    );
  });

  it("is what docs/retention.md says", () => {
    const [, lists] = PAGE_TEXT.split(/<!-- the lists[^>]*-->/);
    expect(lists?.trim()).toBe(retentionPage());
  });

  it("erases every kind of thing that can be marked as deleted", async () => {
    const { results } = await env.DB.prepare(
      `SELECT m.name FROM sqlite_master m JOIN pragma_table_info(m.name) c
       WHERE m.type = 'table' AND c.name = 'deleted_at'`,
    ).all<{ name: string }>();
    const erasable = new Set(ERASABLE.map((kind) => kind.table));
    expect(
      results
        .map((row) => row.name)
        .filter((name) => !erasable.has(name) && !LEAVING.includes(name))
        .sort(),
    ).toEqual([
      // These three only ever go with their item.
      "contents",
      // An item waits in Deleted for its member.
      "items",
      "renditions",
      "snapshots",
      // An account goes by its own step (`account-removal.ts`).
      "users",
    ]);
  });
});

describe("deleted means deleted", () => {
  it("leaves a thing brought back while the step runs its file and its vector", async () => {
    const alice = await member();
    const { highlight, item } = alice.library;
    const media = `captures/${alice.id}/${item}/${highlight}.png`;
    await env.SNAPSHOTS.put(media, new Uint8Array(10));
    await env.DB.prepare("UPDATE highlights SET media_key = ? WHERE id = ?")
      .bind(media, highlight)
      .run();
    vectors.vectors.set(`${alice.id}|highlight:${highlight}`, {
      id: `highlight:${highlight}`,
      values: [1],
      namespace: alice.id,
    });
    await new Highlights(env.DB, alice.id).remove(highlight);
    await deletedLongAgo(alice.id);
    // Undo lands just after the step found what is due.
    let undone = false;
    const db = new Proxy(env.DB, {
      get(target, key) {
        if (key !== "prepare") {
          const value = Reflect.get(target, key);
          return typeof value === "function" ? value.bind(target) : value;
        }
        return (sql: string) => {
          const statement = target.prepare(sql);
          if (!sql.includes("t.media_key AS file")) return statement;
          return {
            bind: (...values: unknown[]) => ({
              all: async () => {
                const found = await statement.bind(...values).all();
                await target
                  .prepare("UPDATE highlights SET deleted_at = NULL WHERE id = ?")
                  .bind(highlight)
                  .run();
                undone = true;
                return found;
              },
            }),
          };
        };
      },
    });
    await runRetention({ ...testEnv, DB: db });
    expect(undone).toBe(true);
    expect(await count("highlights WHERE id = ?", highlight)).toBe(1);
    expect(await env.SNAPSHOTS.head(media)).not.toBeNull();
    expect(vectors.vectors.has(`${alice.id}|highlight:${highlight}`)).toBe(true);
  });

  it("erases a highlight and its note with every copy of their words", async () => {
    const alice = await member();
    const bob = await member("Bob");
    const { highlight, note } = alice.library;
    const media = `captures/${alice.id}/${alice.library.item}/${highlight}.png`;
    await env.SNAPSHOTS.put(media, new Uint8Array(10));
    await env.DB.prepare(
      "UPDATE highlights SET media_key = ?, quote = 'thequotedwords' WHERE id = ?",
    )
      .bind(media, highlight)
      .run();
    // What was written about it: a change, a line of the log, a card that shows it, and a
    // housekeeping card that lists the line.
    const line = new Activities(env.DB, alice.id).record({
      role: "assistant",
      action: "highlight",
      targetType: "highlight",
      targetId: highlight,
      summary: "Highlighted “thequotedwords”",
      reason: "thequotedwords matter",
      undo: [{ op: "remove", table: "highlights", id: highlight }],
    });
    await env.DB.batch([
      ...line.statements,
      env.DB.prepare(
        "INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at) VALUES (?, 'highlight', ?, 'upsert', ?, 1)",
      ).bind(alice.id, highlight, JSON.stringify({ quote: "thequotedwords" })),
      env.DB.prepare(
        `INSERT INTO cards (id, user_id, kind, body, refs, fades_at, created_at, updated_at)
         VALUES (?, ?, 'recall', 'thequotedwords', ?, 1, 1, 1)`,
      ).bind(newId(), alice.id, JSON.stringify([{ type: "highlight", id: highlight }])),
      env.DB.prepare(
        `INSERT INTO cards (id, user_id, kind, day, body, data, fades_at, created_at, updated_at)
         VALUES (?, ?, 'changes', '2026-12-01', '1 change', ?, 1, 1, 1)`,
      ).bind(
        newId(),
        alice.id,
        JSON.stringify({ lines: [{ activityId: line.id, summary: "thequotedwords" }] }),
      ),
    ]);
    for (const [kind, id] of [
      ["highlight", highlight],
      ["note", note],
    ])
      vectors.vectors.set(`${alice.id}|${kind}:${id}`, {
        id: `${kind}:${id}`,
        values: [1],
        namespace: alice.id,
      } as never);
    const bobs = await everythingOf(bob.id);

    expect(await new Highlights(env.DB, alice.id).remove(highlight)).toBe(true);
    // For thirty days it can still be brought back, so all of it is still there.
    await runRetention(testEnv);
    expect(await count("highlights WHERE id = ?", highlight)).toBe(1);

    await deletedLongAgo(alice.id);
    const counts = await runRetention(testEnv);
    expect(counts.erased).toBeGreaterThanOrEqual(3);
    expect(counts.files).toBe(1);
    expect(await count("highlights WHERE id = ?", highlight)).toBe(0);
    expect(await count("notes WHERE id = ?", note)).toBe(0);
    expect(await env.SNAPSHOTS.head(media)).toBeNull();
    expect(vectors.vectors.has(`${alice.id}|highlight:${highlight}`)).toBe(false);
    expect(vectors.vectors.has(`${alice.id}|note:${note}`)).toBe(false);
    const left = await everythingOf(alice.id);
    for (const [table, rows] of Object.entries(left))
      expect(rows.includes("thequotedwords"), table).toBe(false);
    // The change log keeps one row for each: that it is gone.
    const { results } = await env.DB.prepare(
      "SELECT op, fields FROM changes WHERE user_id = ? AND entity = 'highlight' AND entity_id = ?",
    )
      .bind(alice.id, highlight)
      .all();
    expect(results).toEqual([{ op: "delete", fields: "{}" }]);
    // The rest of her library, and all of his, is as it was.
    expect(await count("items WHERE user_id = ?", alice.id)).toBe(1);
    expect(await count("memberships WHERE user_id = ?", alice.id)).toBe(1);
    expect(await everythingOf(bob.id)).toEqual(bobs);

    const again = await runRetention(testEnv);
    expect(again).toMatchObject({ erased: 0, files: 0, history: 0 });
  });

  it("leaves what went to Deleted with an item until the item goes, and then takes all of it", async () => {
    const alice = await member();
    const { item, highlight, note, link } = alice.library;
    const remove = (query = "") =>
      call(`/items/${item}${query}`, { method: "DELETE", cookie: alice.cookie });
    expect((await remove()).status).toBe(204);
    // As if she had done it forty days ago: item, highlight, note and link carry one time.
    const at = ago(40);
    for (const table of ["items", "highlights", "notes", "links"])
      await env.DB.prepare(
        `UPDATE ${table} SET deleted_at = ? WHERE user_id = ? AND deleted_at IS NOT NULL`,
      )
        .bind(at, alice.id)
        .run();
    await runRetention(testEnv);
    for (const [table, id] of [
      ["items", item],
      ["highlights", highlight],
      ["notes", note],
      ["links", link],
    ])
      expect(await count(`${table} WHERE id = ?`, id), table).toBe(1);

    // Deleted for good: the log's line about it and what quotes it go in the same moment.
    expect((await remove("?permanently=true")).status).toBe(204);
    expect(await count("items WHERE id = ?", item)).toBe(0);
    expect(await count("activities WHERE user_id = ? AND target_id = ?", alice.id, item)).toBe(0);
  });

  it("erases everything else a member can delete, in one go", async () => {
    const alice = await member();
    // All of it marked, as if she had emptied her library piece by piece, each at its own time.
    let i = 0;
    for (const table of new Set(ERASABLE.map((kind) => kind.table)))
      if (table !== "activities" && table !== "page_revisions")
        await env.DB.prepare(`UPDATE ${table} SET deleted_at = ? WHERE user_id = ?`)
          .bind(ago(DELETED_DAYS + 1) - ++i, alice.id)
          .run();
    // What waits for something else goes in the same run or the next.
    await runRetention(testEnv);
    await runRetention(testEnv);
    // The activity log goes by its age, but for the lines about what is gone.
    for (const table of new Set(ERASABLE.map((kind) => kind.table)))
      if (table !== "activities")
        expect(await count(`${table} WHERE user_id = ?`, alice.id), table).toBe(0);
    const { results } = await env.DB.prepare(
      "SELECT entity, fields FROM changes WHERE user_id = ? AND fields LIKE ?",
    )
      .bind(alice.id, `%${CANARY}%`)
      .all<{ entity: string }>();
    // Only what is still there: the item, its text and its summary, and her settings.
    expect([...new Set(results.map((row) => row.entity))].sort()).toEqual(
      expect.not.arrayContaining(["highlight", "note", "page", "collection", "draft", "memory"]),
    );
  });

  it("says so when an undo would bring back what is gone for good", async () => {
    const alice = await member();
    const line = new Activities(env.DB, alice.id).record({
      action: "merge_topics",
      targetType: "topic",
      targetId: newId(),
      summary: "Merged two Topics",
      reason: "They were one.",
      undo: [{ op: "restore", table: "topics", id: newId() }],
    });
    await env.DB.batch(line.statements);
    const undone = await call(`/activity/${line.id}/undo`, {
      method: "POST",
      cookie: alice.cookie,
    });
    expect(undone.status).toBe(409);
    expect(await undone.json()).toEqual({
      error: "What this would bring back was deleted for good.",
    });
    expect(await count("activities WHERE id = ? AND undone_at IS NULL", line.id)).toBe(1);
  });

  it("brings back the rest of what an action did, unless the rest hangs on what is gone", async () => {
    const alice = await member();
    const { topic, item } = alice.library;
    const lost = newId();
    const undo = async (steps: Parameters<Activities["record"]>[0]["undo"]) => {
      const activities = new Activities(env.DB, alice.id);
      const line = activities.record({
        action: "tidy",
        targetType: "topic",
        targetId: newId(),
        summary: "Tidied up",
        reason: "They were one.",
        undo: steps,
      });
      await env.DB.batch(line.statements);
      return activities.undo(line.id);
    };
    await env.DB.prepare("UPDATE topics SET deleted_at = 1 WHERE id = ?").bind(topic).run();
    const done = await undo([
      { op: "restore", table: "topics", id: lost },
      { op: "restore", table: "topics", id: topic },
    ]);
    expect(done).toMatchObject({ summary: "Tidied up" });
    expect(await count("topics WHERE id = ? AND deleted_at IS NULL", topic)).toBe(1);
    // All it could bring back is gone, and it changed something else too: that is undone.
    expect(
      await undo([
        { op: "restore", table: "topics", id: lost },
        { op: "set", table: "topics", id: topic, values: { name: "As it was called" } },
      ]),
    ).toMatchObject({ summary: "Tidied up" });
    expect(await count("topics WHERE id = ? AND name = 'As it was called'", topic)).toBe(1);
    // A highlight is never moved to an item that is no more.
    expect(
      await undo([
        { op: "restore_item", table: "items", id: lost },
        { op: "restore", table: "topics", id: topic },
        { op: "set", table: "highlights", id: alice.library.highlight, values: { item_id: lost } },
      ]),
    ).toBe("gone");
    expect(await count("highlights WHERE item_id = ?", item)).toBeGreaterThanOrEqual(1);
  });
});

describe("what is over by its age", () => {
  it("deletes leftovers, events, the ledger and the history, each at its own age", async () => {
    const alice = await member();
    const { page } = alice.library;
    const insert = (table: string, row: Record<string, unknown>) =>
      env.DB.prepare(
        `INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row)
          .map(() => "?")
          .join(", ")})`,
      )
        .bind(...Object.values(row))
        .run();
    const own = { user_id: alice.id };
    const pairs: [string, (days: number) => Record<string, unknown>, number][] = [
      [
        "events",
        (d) => ({
          id: newId(),
          ...own,
          kind: "opened",
          target_type: "item",
          target_id: "i",
          created_at: ago(d),
        }),
        EVENT_DAYS,
      ],
      [
        "usage",
        (d) => ({
          id: newId(),
          ...own,
          workload: "agent",
          priority: "background",
          input_units: 1,
          output_units: 1,
          cost_micro_eur: 1,
          created_at: ago(d),
        }),
        LEDGER_DAYS,
      ],
      [
        "activities",
        (d) => ({
          id: newId(),
          ...own,
          role: "librarian",
          action: "tag",
          target_type: "tag",
          target_id: newId(),
          summary: "s",
          reason: "r",
          undo: "[]",
          created_at: ago(d),
          updated_at: ago(d),
        }),
        HISTORY_DAYS,
      ],
      [
        "cards",
        (d) => ({
          id: newId(),
          ...own,
          kind: "insight",
          state: "faded",
          body: "b",
          fades_at: ago(d),
          created_at: ago(500), // its year starts when it closed
          updated_at: ago(d),
        }),
        HISTORY_DAYS,
      ],
      [
        "idempotency_keys",
        (d) => ({
          ...own,
          key: newId(),
          method: "POST",
          path: "/items",
          body_hash: "h",
          state: "done",
          claim: "c",
          created_at: ago(d),
        }),
        7,
      ],
      [
        "sessions",
        (d) => ({ token_hash: newId(), ...own, created_at: ago(400), expires_at: ago(d) }),
        0,
      ],
    ];
    for (const [table, row, days] of pairs) {
      const before = (await count(`${table} WHERE user_id = ?`, alice.id)) as number;
      await insert(table, row(days + 1));
      await insert(table, row(days - 1));
      await runRetention(testEnv);
      expect(await count(`${table} WHERE user_id = ?`, alice.id), table).toBe(before + 1);
    }

    // A line of history leaves nothing in the change log: neither what it said, nor that it went.
    const id = newId();
    const line = (pairs.find(([table]) => table === "activities") as (typeof pairs)[number])[1](
      HISTORY_DAYS + 1,
    );
    await insert("activities", { ...line, id });
    await env.DB.prepare(
      "INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at) VALUES (?, 'activity', ?, 'upsert', '{}', 1)",
    )
      .bind(alice.id, id)
      .run();
    await runRetention(testEnv);
    expect(await count("activities WHERE id = ?", id)).toBe(0);
    expect(await count("changes WHERE entity_id = ?", id)).toBe(0);
    // An earlier version of a page goes a year after it was replaced, with what it cites; the
    // current one never.
    for (const revision of [0, -1])
      await insert("page_revisions", {
        id: newId(),
        ...own,
        page_id: page,
        revision,
        title: "t",
        summary: "",
        body: "b",
        cause: "compile",
        created_at: ago(HISTORY_DAYS + 1),
      });
    for (const revision of [-1, 0, 1])
      await insert("page_citations", {
        id: newId(),
        ...own,
        page_id: page,
        revision,
        target_type: "item",
        target_id: alice.library.item,
        item_id: alice.library.item,
        created_at: 1,
      });
    const replaced = (at: number) =>
      env.DB.prepare("UPDATE page_revisions SET created_at = ? WHERE page_id = ? AND revision = 1")
        .bind(at, page)
        .run();
    await replaced(ago(10));
    await runRetention(testEnv);
    const revisions = async (table: string) =>
      (
        await env.DB.prepare(`SELECT DISTINCT revision FROM ${table} WHERE page_id = ? ORDER BY 1`)
          .bind(page)
          .all<{ revision: number }>()
      ).results.map((row) => row.revision);
    expect(await revisions("page_revisions")).toEqual([0, 1]);
    expect(await revisions("page_citations")).toEqual([0, 1]);
    await replaced(ago(HISTORY_DAYS + 1));
    await runRetention(testEnv);
    expect(await revisions("page_revisions")).toEqual([1]);
    expect(await revisions("page_citations")).toEqual([1]);
  });

  it("keeps an open card, and the line that puts pages back while its item waits in Deleted", async () => {
    const alice = await member();
    const { item, card } = alice.library;
    const line = newId();
    await env.DB.batch([
      env.DB.prepare("UPDATE cards SET created_at = 1, updated_at = 1 WHERE id = ?").bind(card),
      env.DB.prepare(
        `INSERT INTO activities (id, user_id, role, action, target_type, target_id, summary, reason, undo, created_at, updated_at)
         VALUES (?, ?, 'librarian', 'withdraw_sources', 'item', ?, 's', 'r', '[]', 1, 1)`,
      ).bind(line, alice.id, item),
      env.DB.prepare("UPDATE items SET deleted_at = ? WHERE id = ?").bind(ago(500), item),
    ]);
    await runRetention(testEnv);
    expect(await count("cards WHERE id = ?", card)).toBe(1);
    expect(await count("activities WHERE id = ?", line)).toBe(1);
    await env.DB.prepare("UPDATE items SET deleted_at = NULL WHERE id = ?").bind(item).run();
    await runRetention(testEnv);
    expect(await count("activities WHERE id = ?", line)).toBe(0);
  });

  it("goes on past a kind that fails, and still ends as failed", async () => {
    const alice = await member();
    const [tag, topic] = [newId(), newId()];
    const gone = ago(DELETED_DAYS + 1);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO tags (id, user_id, name, created_at, updated_at, deleted_at) VALUES (?, ?, 'stuck', 1, 1, ?)",
      ).bind(tag, alice.id, gone),
      env.DB.prepare(
        "INSERT INTO topics (id, user_id, name, created_at, updated_at, deleted_at) VALUES (?, ?, 'after it', 1, 1, ?)",
      ).bind(topic, alice.id, gone),
      env.DB.prepare(
        "INSERT INTO collections (id, user_id, name, used_at, created_at, updated_at, deleted_at) VALUES (?, ?, 'jammed', 1, 1, 1, ?)",
      ).bind(newId(), alice.id, gone),
      env.DB.prepare(
        `CREATE TRIGGER jammed_collection BEFORE DELETE ON collections WHEN OLD.name = 'jammed'
         BEGIN SELECT RAISE(ABORT, 'jammed'); END`,
      ),
      env.DB.prepare(
        `CREATE TRIGGER stuck_tag BEFORE DELETE ON tags WHEN OLD.name = 'stuck'
         BEGIN SELECT RAISE(ABORT, 'stuck'); END`,
      ),
    ]);
    try {
      await expect(runRetention(testEnv)).rejects.toThrow(/jammed.*; .*stuck/);
      expect(await count("tags WHERE id = ?", tag)).toBe(1);
      expect(await count("topics WHERE id = ?", topic)).toBe(0);
    } finally {
      await env.DB.prepare("DROP TRIGGER stuck_tag").run();
      await env.DB.prepare("DROP TRIGGER jammed_collection").run();
    }
    await runRetention(testEnv);
    expect(await count("tags WHERE id = ?", tag)).toBe(0);
  });

  it("goes on in the next run when one run is not enough, and runs as a background job", async () => {
    const alice = await member();
    for (let i = 0; i < 250; i++)
      await env.DB.prepare(
        "INSERT INTO tags (id, user_id, name, created_at, updated_at, deleted_at) VALUES (?, ?, ?, 1, 1, ?)",
      )
        .bind(newId(), alice.id, `old ${i}`, ago(DELETED_DAYS + 1))
        .run();
    const old = () => count("tags WHERE user_id = ? AND deleted_at IS NOT NULL", alice.id);
    await runRetention(testEnv, Date.now(), 1);
    const left = (await old()) as number;
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThanOrEqual(250);
    expect(Object.keys(await runJob(testEnv, "retention", true)).sort()).toEqual([
      "erased",
      "files",
      "history",
      "left",
      "leftovers",
      "posts",
      // What deleting for good left half done (decision 1516).
      "purged",
      // How many libraries in a store of their own were asked to look now (decision 1151).
      "stores",
    ]);
    expect(await old()).toBe(0);
  });
});

describe("the shared X cache", () => {
  const keep = async (id: string, days: number, thread = [id]) => {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO x_captures (post_id, thread, post_ids, all_ids, fetched_at) VALUES (?, '[]', ?, ?, ?)",
      ).bind(id, JSON.stringify(thread), JSON.stringify(thread), ago(days)),
      ...thread.map((post) =>
        env.DB.prepare("INSERT INTO x_capture_posts (post_id, capture_id) VALUES (?, ?)").bind(
          post,
          id,
        ),
      ),
      env.DB.prepare("INSERT INTO x_edits (post_id, reported_at, read_at) VALUES (?, 1, 2)").bind(
        id,
      ),
    ]);
  };
  const save = async (userId: string, url: string, deletedAt: number | null = null) => {
    const id = newId();
    await env.DB.prepare(
      "INSERT INTO items (id, user_id, url, status, created_at, updated_at, deleted_at) VALUES (?, ?, ?, 'ready', 1, 1, ?)",
    )
      .bind(id, userId, url, deletedAt)
      .run();
    return id;
  };

  it("deletes a kept post once no library holds it", async () => {
    const { id: userId } = await createUser();
    // Four posts kept long ago (saved, saved as another post of its thread, waiting in somebody's
    // Deleted, held by nobody) and one kept lately.
    const base = 7_700_000_000_000_000_000n + BigInt(Date.now());
    const [saved, thread, second, waiting, unheld, fresh] = [0n, 1n, 2n, 3n, 4n, 5n].map((n) =>
      String(base + n),
    ) as [string, string, string, string, string, string];
    await keep(saved, X_UNHELD_DAYS + 1);
    await keep(thread, X_UNHELD_DAYS + 1, [thread, second]);
    await keep(waiting, X_UNHELD_DAYS + 1);
    await keep(unheld, X_UNHELD_DAYS + 1);
    await keep(fresh, X_UNHELD_DAYS - 1);
    const item = await save(userId, `https://x.com/somebody/status/${saved}`);
    await save(userId, `https://x.com/somebody/status/${second}`);
    await save(userId, `https://x.com/somebody/status/${waiting}`, 5);
    // An address that only begins with the post's id is another post.
    await save(userId, `https://x.com/somebody/status/${unheld}9`);

    expect(await forgetXPosts(testEnv)).toBe(1);
    const there = async (table: string, id: string) => count(`${table} WHERE post_id = ?`, id);
    for (const id of [saved, thread, waiting, fresh]) {
      expect(await there("x_captures", id)).toBe(1);
      expect(await there("x_edits", id)).toBe(1);
    }
    for (const table of ["x_captures", "x_capture_posts", "x_edits"])
      expect(await there(table, unheld), table).toBe(0);

    // Deleted for good since: the next look, a week later, finds it held by nobody.
    await env.DB.prepare("DELETE FROM items WHERE id = ?").bind(item).run();
    expect(await forgetXPosts(testEnv)).toBe(0);
    await env.DB.prepare("UPDATE x_captures SET looked_at = ? WHERE post_id = ?")
      .bind(ago(8), saved)
      .run();
    expect(await forgetXPosts(testEnv)).toBe(1);
    expect(await there("x_captures", saved)).toBe(0);

    // The step asks once a day, since it reads every library's addresses.
    await env.DB.prepare("DELETE FROM items WHERE url LIKE ?").bind(`%${waiting}`).run();
    const due = (looked: number) =>
      env.DB.prepare("UPDATE x_captures SET looked_at = ? WHERE post_id = ?")
        .bind(ago(8), waiting)
        .run()
        .then(() =>
          env.DB.prepare("UPDATE x_captures SET looked_at = ? WHERE post_id <> ?")
            .bind(ago(looked), waiting)
            .run(),
        );
    await due(0.5);
    expect((await runRetention(testEnv)).posts).toBe(0);
    await due(2);
    expect((await runRetention(testEnv)).posts).toBe(1);
  });

  it("asks a library in its member's own store before it deletes a post (#1138)", async () => {
    const { id: userId } = await createUser();
    const post = String(7_900_000_000_000_000_000n + BigInt(Date.now()));
    await keep(post, X_UNHELD_DAYS + 1);
    const item = await save(userId, `https://x.com/somebody/status/${post}`);
    await moveToStore(userId);
    // As the mover leaves it: the library's rows are in the store alone.
    await env.DB.prepare("DELETE FROM items WHERE id = ?").bind(item).run();
    const kept = () => count("x_captures WHERE post_id = ?", post);
    await forgetXPosts(testEnv);
    expect(await kept()).toBe(1);

    // Deleted for good there: the look a week later deletes the kept post.
    const store = libraryOf(testEnv, userId, "own");
    await store.prepare("DELETE FROM items WHERE id = ?").bind(item).run();
    await env.DB.prepare("UPDATE x_captures SET looked_at = ? WHERE post_id = ?")
      .bind(ago(8), post)
      .run();
    // While a store cannot be asked, nothing is known to be held by nobody.
    const away = {
      ...testEnv,
      MEMBER_STORE: {
        ...testEnv.MEMBER_STORE,
        getByName: () => ({ statements: async () => ({ failed: "D1_ERROR: away" }) }),
      },
    } as unknown as typeof testEnv;
    await expect(forgetXPosts(away)).rejects.toThrow("away");
    expect(await kept()).toBe(1);
    await forgetXPosts(testEnv);
    expect(await kept()).toBe(0);
    await emptyStore(userId);
  });

  it("gets through every post that is due in one run, a page at a time", async () => {
    const base = 7_800_000_000_000_000_000n + BigInt(Date.now());
    const ids = [0n, 1n, 2n, 3n, 4n].map((n) => String(base + n));
    for (const id of ids) await keep(id, X_UNHELD_DAYS + 1);
    const left = () =>
      count("x_captures WHERE post_id IN (SELECT value FROM json_each(?))", JSON.stringify(ids));
    // Never more than its pages, so a run has an end; the next one goes on.
    expect(await forgetXPosts(testEnv, Date.now(), 2, 1)).toBe(2);
    expect(await left()).toBe(3);
    expect(await forgetXPosts(testEnv, Date.now(), 2)).toBe(3);
    expect(await left()).toBe(0);
  });
});
