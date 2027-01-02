import { env, runInDurableObject } from "cloudflare:test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { JOB_NAMES } from "@library/schema";
import { CONTRACT } from "@library/schema/contract";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { samplePaper } from "../../../packages/extractor/test/make-pdf";
import { runRemovals } from "../src/account-removal";
import { librarianOf, storeFlag } from "../src/agent/runtime";
import { AssistantService } from "../src/assistant-service";
import { type AppEnv, forgetSessions } from "../src/auth";
import { DayFull } from "../src/fair-use";
import { runJob } from "../src/jobs";
import { Library } from "../src/library";
import { useFeeds } from "../src/made-feeds";
import type { StageDeps } from "../src/pipeline";
import { hearRefusals, outsideStore, storeDatabase, tablesIn } from "../src/store/database";
import {
  AT_REGISTER,
  door,
  IN_STORE,
  NOT_MOVED,
  placeOf,
  STORE_JURISDICTION,
  storeOf,
  TRIAL_HEADER,
  WITH_REGISTER,
} from "../src/store/door";
import { MEMBER_HEADER, useStoreBindings } from "../src/store/member-store";
import { isClosed } from "../src/store/moving";
import { PLACE, tablesOf } from "../src/store/places";
import { libraryOf } from "../src/store/remote";
import { schemaOf, standInFor, upToDate } from "../src/store/schema";
import { STORE_MIGRATIONS } from "../src/store/schema.gen";
import { upsertVector, vectorId } from "../src/vectors";
import { answersPlainly, faux } from "./agent";
import { QUERIES as ASKED, BODIES } from "./bodies";
import { StandInFeeds } from "./feeds";
import {
  call,
  createUser,
  drainQueue,
  noFetch,
  passkeyChecked,
  queued,
  resetModels,
  settleBackground,
  testEnv,
  vectors,
  withPortalSetting,
} from "./helpers";
import { article } from "./intelligence";
import { CANARY, type Library as Seeded, seed } from "./isolation-seed";
import { counting } from "./load/counting";
import { QUERIES } from "./load/measure";
import { pathFor } from "./owned";
import { SOURCES } from "./statements";
import { moveToStore } from "./store-copy";

/**
 * A member's store and the door to it (decisions 998 and 1005, #555). Nobody's library lives in
 * a store yet, so these tests set the member's flag themselves and put a page into the store by
 * hand, as the mover will (#560).
 */

const MIGRATIONS = import.meta.glob("../migrations/*.sql", {
  eager: true,
  query: "?raw",
  import: "default",
}) as Record<string, string>;

/** A member whose library is their own store, with one page in it. */
// A store runs on the stand-ins the Worker's tests run on, and every statement a store refuses
// is heard: much of what a route does beside its answer catches its own failures.
const refusals: string[] = [];
beforeAll(() => {
  useStoreBindings(() => ({ AI: testEnv.AI, VECTORS: testEnv.VECTORS, INGEST: testEnv.INGEST }));
  hearRefusals((table) => refusals.push(table));
});
afterAll(() => {
  useStoreBindings(null);
  hearRefusals(null);
});

async function ownMember(title: string) {
  const user = await createUser(title);
  await env.DB.prepare("UPDATE users SET store = 'own' WHERE id = ?").bind(user.id).run();
  let itemId = "";
  await runInDurableObject(storeOf(env, user.id), async (_store, state) => {
    upToDate(state.storage);
    standInFor(state.storage, user.id);
    const db = storeDatabase(state.storage);
    const at = Date.now();
    itemId = crypto.randomUUID();
    await db
      .prepare(
        `INSERT INTO items (id, user_id, url, title, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'ready', ?, ?)`,
      )
      .bind(itemId, user.id, `https://example.com/${itemId}`, title, at, at)
      .run();
  });
  return { ...user, itemId };
}

// Under `STORE=1` every file already runs inside one store, and one object cannot open another.
describe.skipIf(Boolean(env.STORE))("a member's store", () => {
  it("carries the database's own migrations, every one", () => {
    const files = Object.entries(MIGRATIONS)
      .map(([path, sql]) => ({ name: path.split("/").pop() as string, sql }))
      .sort((a, b) => a.name.localeCompare(b.name));
    // After a new migration: `pnpm --filter @library/api store-schema`.
    expect(STORE_MIGRATIONS).toEqual(files);
  });

  it("has the tables when it wakes", async () => {
    const user = await createUser("Waking");
    const state = await storeOf(env, user.id).state();
    expect(state.schema).toEqual(STORE_MIGRATIONS.map((migration) => migration.name));
  });

  it("is made in the European Union everywhere but on a developer's machine", () => {
    // The local runtime has no jurisdictions, so this is shown on a stand-in for the binding.
    const asked: string[] = [];
    const namespace = (place: string) => ({
      jurisdiction(name: string) {
        asked.push(`jurisdiction ${name}`);
        return namespace(name);
      },
      getByName(name: string) {
        asked.push(`${place}: ${name}`);
        return {};
      },
    });
    const binding = namespace("anywhere") as unknown as Env["MEMBER_STORE"];
    for (const ENVIRONMENT of ["staging", "production"] as const) {
      asked.length = 0;
      storeOf(
        { MEMBER_STORE: binding, ENVIRONMENT } as Pick<Env, "MEMBER_STORE" | "ENVIRONMENT">,
        "m",
      );
      expect(asked).toEqual(["jurisdiction eu", "eu: m"]);
    }
    asked.length = 0;
    storeOf({ MEMBER_STORE: binding, ENVIRONMENT: "local" }, "m");
    expect(asked).toEqual(["anywhere: m"]);
    expect(STORE_JURISDICTION).toBe("eu");
  });

  it("brings an older store forward, with what it holds", async () => {
    const user = await createUser("Older store");
    const older = STORE_MIGRATIONS.filter((migration) => migration.name < "0069");
    await runInDurableObject(env.MEMBER_STORE.getByName(`older-${user.id}`), async (_s, state) => {
      // The object's own constructor brought it up to date: begin again from nothing.
      await state.storage.deleteAll();
      expect(upToDate(state.storage, older).applied).toEqual(older.map((m) => m.name));
      standInFor(state.storage, user.id);
      const db = storeDatabase(state.storage);
      const library = new Library(db, user.id);
      await db
        .prepare(
          `INSERT INTO items (id, user_id, url, title, status, created_at, updated_at)
           VALUES ('kept', ?, 'https://example.com/kept', 'Kept', 'ready', 1, 1)`,
        )
        .bind(user.id)
        .run();
      // New code wakes it: only what is missing is applied, and the page is still there.
      const now = upToDate(state.storage);
      expect(now.applied).toEqual(
        STORE_MIGRATIONS.filter((migration) => migration.name >= "0069").map((m) => m.name),
      );
      expect(now.ahead).toEqual([]);
      expect((await library.getItem("kept"))?.title).toBe("Kept");
      // Waking it again applies nothing.
      expect(upToDate(state.storage).applied).toEqual([]);
    });
  });

  it("rebuilds a table in a store that holds rows other tables point to", async () => {
    // A migration that changes a column cannot alter the table: it builds it again (decision
    // 1089's line allows the drop). The database does that once, for everyone; a store does it
    // alone, on its member's rows, when it next wakes. The rows are set aside, the table is
    // dropped and made under its own name, and the rows come back: making it under another
    // name and renaming it leaves the rows that point to it counted as pointing to nothing,
    // in the database as in a store (`docs/architecture.md`, "Changing the database").
    const user = await createUser("Rebuilt store");
    const library = await seed(user);
    await moveToStore(user.id);
    // The copy turned the flag: other files' backups and steps count on `shared`.
    await env.DB.prepare("UPDATE users SET store = 'shared' WHERE id = ?").bind(user.id).run();
    await runInDurableObject(storeOf(env, user.id), async (_store, state) => {
      const sql = state.storage.sql;
      const all = (statement: string) => sql.exec(statement).toArray();
      const everything = () =>
        Object.fromEntries(
          tablesOf("store")
            .filter((table) => table !== "search_index")
            .map((table) => [table, all(`SELECT * FROM ${table} ORDER BY rowid`)]),
        );
      const before = everything();
      expect(before.items).toHaveLength(1);
      expect((before.highlights ?? []).length).toBeGreaterThan(0);
      const made = all("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'items'");
      const table = String(made[0]?.sql ?? "").replace(/^CREATE TABLE "?items"?/, "");
      const beside = all(
        `SELECT sql FROM sqlite_master WHERE tbl_name = 'items' AND type IN ('index', 'trigger')
           AND sql IS NOT NULL ORDER BY name`,
      ).map((row) => row.sql as string);
      expect(beside.length).toBeGreaterThan(0);
      const rebuild = [
        "-- Allowed by decision 1089",
        "PRAGMA defer_foreign_keys = ON;",
        "CREATE TABLE items_kept AS SELECT * FROM items;",
        "DROP TABLE items;",
        `CREATE TABLE items${table};`,
        "INSERT INTO items SELECT * FROM items_kept;",
        "DROP TABLE items_kept;",
        ...beside.map((statement) => `${statement};`),
      ].join("\n");
      const now = upToDate(state.storage, [
        ...STORE_MIGRATIONS,
        { name: "9998_rebuild.sql", sql: rebuild },
      ]);
      expect(now.applied).toEqual(["9998_rebuild.sql"]);

      // Every row is where it was, and what pointed to the table points to it still.
      expect(everything()).toEqual(before);
      expect(all("PRAGMA foreign_key_check")).toEqual([]);
      expect(
        all(
          `SELECT sql FROM sqlite_master WHERE tbl_name = 'items' AND type IN ('index', 'trigger')
             AND sql IS NOT NULL ORDER BY name`,
        ).map((row) => row.sql),
      ).toEqual(beside);
      // The store still checks what a row points to.
      expect(() =>
        sql.exec("UPDATE highlights SET item_id = 'nothing' WHERE user_id = ?", user.id),
      ).toThrow(/FOREIGN KEY/);
      // And the library reads as before.
      const db = storeDatabase(state.storage);
      expect((await new Library(db, user.id).getItem(library.item))?.id).toBe(library.item);

      // A rebuild that loses a row others point to is refused whole, and the store is as it was.
      const losing = rebuild
        .replace("INSERT INTO items SELECT * FROM items_kept;", "")
        .replace("9998", "9999");
      expect(() =>
        upToDate(state.storage, [
          ...STORE_MIGRATIONS,
          { name: "9998_rebuild.sql", sql: rebuild },
          { name: "9999_losing.sql", sql: losing },
        ]),
      ).toThrow(
        expect.objectContaining({
          migration: "9999_losing.sql",
          cause: expect.objectContaining({
            message: expect.stringContaining("rows that point to nothing"),
          }),
        }),
      );
      expect(schemaOf(state.storage)).not.toContain("9999_losing.sql");
      expect(everything()).toEqual(before);
    });
  }, 60_000);

  it("lets older code work on a store a newer release brought forward", async () => {
    const user = await createUser("Newer store");
    await runInDurableObject(env.MEMBER_STORE.getByName(`newer-${user.id}`), async (_s, state) => {
      const newer = [
        ...STORE_MIGRATIONS,
        // What a later release adds (decision 1088: it adds, and takes nothing away).
        { name: "9999_later.sql", sql: "ALTER TABLE items ADD COLUMN later TEXT;" },
      ];
      upToDate(state.storage, newer);
      standInFor(state.storage, user.id);
      const db = storeDatabase(state.storage);
      await db
        .prepare(
          `INSERT INTO items (id, user_id, url, title, status, created_at, updated_at, later)
           VALUES ('kept', ?, 'https://example.com/kept', 'Kept', 'ready', 1, 1, 'x')`,
        )
        .bind(user.id)
        .run();
      // Yesterday's code after a rollback: it knows nothing of the last migration, says so, and
      // neither fails nor undoes it.
      const state2 = upToDate(state.storage);
      expect(state2).toEqual({ applied: [], ahead: ["9999_later.sql"] });
      expect(schemaOf(state.storage)).toContain("9999_later.sql");
      expect((await new Library(db, user.id).getItem("kept"))?.title).toBe("Kept");
    });
  });

  it("is emptied with its account, and not before", async () => {
    const alice = await ownMember("Leaving");
    const rows = () =>
      runInDurableObject(
        storeOf(env, alice.id),
        (_store, state) =>
          state.storage.sql.exec("SELECT COUNT(*) AS n FROM sqlite_master").one().n as number,
      );
    expect(await rows()).toBeGreaterThan(50);
    // An account that is open, or still within its time to undo, keeps its store.
    expect(await storeOf(env, alice.id).forget(alice.id)).toBe(false);
    await env.DB.prepare("UPDATE users SET paused_at = ?1, removal_at = ?1 WHERE id = ?2")
      .bind(Date.now() + 60_000, alice.id)
      .run();
    expect(await storeOf(env, alice.id).forget(alice.id)).toBe(false);
    expect(await rows()).toBeGreaterThan(50);
    await env.DB.prepare("UPDATE users SET removal_at = ? WHERE id = ?")
      .bind(Date.now() - 1, alice.id)
      .run();
    // Nobody empties it under another member's name.
    const bob = await createUser("Not leaving");
    expect(await storeOf(env, alice.id).forget(bob.id)).toBe(false);
    // Its library's vectors go first: they are named by ids that only the store's rows know.
    await upsertVector(testEnv.VECTORS, alice.id, "item", alice.itemId, [0.1, 0.2]);
    const hers = () => [...vectors.vectors.keys()].filter((key) => key.startsWith(`${alice.id}|`));
    expect(await hers()).toEqual([`${alice.id}|item:${alice.itemId}`]);
    expect(await storeOf(env, alice.id).forget(alice.id)).toBe(true);
    expect(await rows()).toBe(0);
    expect(await hers()).toEqual([]);
    // An account that never had a library in a store leaves nothing behind there either: the
    // store is not filled with tables only to be emptied.
    const carol = await createUser("Never moved");
    await env.DB.prepare("UPDATE users SET paused_at = ?1, removal_at = ?1 WHERE id = ?2")
      .bind(Date.now() - 1, carol.id)
      .run();
    expect(await storeOf(env, carol.id).forget(carol.id)).toBe(true);
    await runInDurableObject(storeOf(env, carol.id), (_store, state) => {
      expect(state.storage.sql.exec("SELECT COUNT(*) AS n FROM sqlite_master").one().n).toBe(0);
    });
  });

  it("deletes a large library's vectors a part a call, and empties the store only after the last", async () => {
    const alice = await ownMember("Leaving with much");
    // 10,100 notes: the hundred calls of one go take 10,000 of them, a hundred to a call. And
    // exactly a hundred highlights, a full page with nothing after it.
    await runInDurableObject(storeOf(env, alice.id), (_store, state) => {
      const sql = state.storage.sql;
      sql.exec(
        `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 10099)
         INSERT INTO notes (id, user_id, item_id, target_type, target_id, body, created_at, updated_at)
         SELECT printf('n%05d', i), ?1, ?2, 'item', ?2, 'a note', 1, 1 FROM n`,
        alice.id,
        alice.itemId,
      );
      sql.exec(
        `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 99)
         INSERT INTO highlights (id, user_id, item_id, quote, prefix, suffix, created_at, updated_at)
         SELECT printf('h%03d', i), ?1, ?2, 'a quote', '', '', 1, 1 FROM n`,
        alice.id,
        alice.itemId,
      );
    });
    const kept = [
      ["note", "n00000"],
      ["note", "n09999"],
      ["note", "n10000"],
      ["note", "n10099"],
      ["highlight", "h000"],
      ["highlight", "h099"],
      ["item", alice.itemId],
    ] as const;
    for (const [kind, id] of kept)
      await upsertVector(testEnv.VECTORS, alice.id, kind, id, [0.1, 0.2]);
    const hers = () =>
      [...vectors.vectors.keys()]
        .filter((key) => key.startsWith(`${alice.id}|`))
        .map((key) => key.slice(alice.id.length + 1))
        .sort();
    const notes = () =>
      runInDurableObject(
        storeOf(env, alice.id),
        (_store, state) =>
          state.storage.sql.exec("SELECT COUNT(*) AS n FROM notes").one().n as number,
      );
    await env.DB.prepare("UPDATE users SET paused_at = ?1, removal_at = ?1 WHERE id = ?2")
      .bind(Date.now() - 1, alice.id)
      .run();
    // The first go ends at its hundredth call: the first 10,000 notes' vectors are gone, the
    // rest are still there, and so is every row, which the next go finds its way by.
    expect(await storeOf(env, alice.id).forget(alice.id)).toBe("more");
    expect(hers()).toEqual(
      [
        "highlight:h000",
        "highlight:h099",
        `item:${alice.itemId}`,
        "note:n10000",
        "note:n10099",
      ].sort(),
    );
    expect(await notes()).toBe(10_100);
    // The next go begins where the note says: the last hundred notes (a full page, then an
    // empty one), the hundred highlights likewise, and the rest. Then the store is emptied.
    expect(await storeOf(env, alice.id).forget(alice.id)).toBe(true);
    expect(hers()).toEqual([]);
    expect(
      await runInDurableObject(
        storeOf(env, alice.id),
        (_store, state) =>
          state.storage.sql.exec("SELECT COUNT(*) AS n FROM sqlite_master").one().n as number,
      ),
    ).toBe(0);
  });

  it("holds up only its own account's removal when it cannot be reached", async () => {
    const due = async (name: string) => {
      const user = await createUser(name);
      await env.DB.prepare("UPDATE users SET paused_at = ?1, removal_at = ?1 WHERE id = ?2")
        .bind(Date.now() - 1, user.id)
        .run();
      return user;
    };
    const stuck = await due("Whose store is away");
    const other = await due("Whose store answers");
    const large = await due("Whose store has vectors left to delete");
    const there = async (id: string) =>
      (await env.DB.prepare("SELECT 1 AS n FROM users WHERE id = ?").bind(id).first("n")) === 1;
    // A namespace whose store for one member cannot be reached.
    const away = {
      getByName: (name: string) =>
        name === stuck.id
          ? {
              forget: async () => {
                throw new Error("the store is away");
              },
            }
          : name === large.id
            ? { forget: async () => "more" }
            : env.MEMBER_STORE.getByName(name),
    } as unknown as Env["MEMBER_STORE"];
    await expect(runRemovals({ ...testEnv, MEMBER_STORE: away })).rejects.toThrow(
      /could not be deleted and will be tried again: the store is away/,
    );
    // The account whose store did not answer keeps everything, so nothing of it is left without
    // an account to find it by; every other account went.
    expect(await there(stuck.id)).toBe(true);
    expect(await there(other.id)).toBe(false);
    // One whose store is not done with its vectors waits too, and that is no failure.
    expect(await there(large.id)).toBe(true);
    // The next run, with the store back, finishes it.
    await runRemovals(testEnv);
    expect(await there(stuck.id)).toBe(false);
    expect(await there(large.id)).toBe(false);
  });

  it("refuses a statement that reaches the register", async () => {
    expect(outsideStore("SELECT id FROM items WHERE user_id = ?")).toBeNull();
    expect(outsideStore("SELECT i.id FROM items i JOIN users u ON u.id = i.user_id")).toBe("users");
    expect(outsideStore("INSERT INTO usage (id) VALUES (?)")).toBe("usage");
    expect(outsideStore("SELECT 1 FROM x_captures WHERE id = ?")).toBe("x_captures");
    // A list of tables is read to its end, with or without names for them.
    expect(outsideStore("SELECT 1 FROM items i, usage u WHERE u.user_id = i.user_id")).toBe(
      "usage",
    );
    expect(outsideStore("SELECT 1 FROM items AS i,notes n , sessions")).toBe("sessions");
    expect(
      outsideStore("SELECT i.id, i.title FROM items i, notes n WHERE n.item_id = i.id"),
    ).toBeNull();
    const user = await createUser("Guarded");
    await runInDurableObject(storeOf(env, user.id), async (_store, state) => {
      upToDate(state.storage);
      const db = storeDatabase(state.storage, { only: "store" });
      expect(() => db.prepare("SELECT name FROM users WHERE id = ?")).toThrow(/users is not in/);
      expect(await db.prepare("SELECT COUNT(*) AS n FROM items").first("n")).toBe(0);
    });
  });
});

/** What an answer says, without what differs from one call to the next. */
async function said(response: Response): Promise<string> {
  const type = response.headers.get("Content-Type") ?? "";
  // `asOf` is the moment of the answer itself.
  if (type.includes("json"))
    return `${response.status} ${(await response.text()).replace(/"asOf":\d+/g, '"asOf":0')}`;
  const bytes = new Uint8Array(await response.arrayBuffer());
  return `${response.status} ${type} ${bytes.length} bytes`;
}

/**
 * A search's answer without its order. Keywords are ranked by how rare a word is in the index,
 * and a store's index holds one member's text where the database's holds everyone's: the same
 * results can come in another order, with other scores, and which order depends on what else
 * the shared database holds when the test runs.
 */
function unranked(answer: string): string {
  const from = answer.indexOf("{");
  const body = JSON.parse(answer.slice(from)) as { results?: Record<string, unknown>[] };
  if (!body.results) return answer;
  const results = body.results.map(({ score: _score, ...rest }) => JSON.stringify(rest)).sort();
  return `${answer.slice(0, from)}${JSON.stringify({ ...body, results })}`;
}

/** Every `GET` of the contract a member can call, with where the door sends it. */
const ROUTES = CONTRACT.filter((o) => o.auth !== false).map((o) => ({
  o,
  name: `${o.method.toUpperCase()} ${o.path}`,
  place: placeOf(o.method.toUpperCase(), o.path.replace(/\{(\w+)\}/g, "x")),
}));
const READS = ROUTES.filter((route) => route.o.method === "get");
const CHANGES = ROUTES.filter((route) => route.o.method !== "get");

const UNMEASURED = "the test's library gives it nothing to do, so it was not measured at work";

/**
 * Routes the door does not hand to a store yet, each with why. An `own` member is told "not ready
 * yet" for these until #556 splits them.
 */
/** Nothing waits any more: a route that must, for a member whose library moved, is named here. */
const NOT_YET: Record<string, string> = {};

const YOUTUBE = "https://www.youtube.com/watch?v=q1Talk";
const RECORDING = "https://cdn.example/a-walk.mp3";
/** A picture of one pixel, as a client sends the one it drew. */
const PIXEL =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const OPML = `<?xml version="1.0" encoding="UTF-8"?><opml version="1.0"><head><title>A list</title></head>
<body><outline text="Field notes" type="rss" xmlUrl="https://fieldnotes.example.org/feed/"/></body></opml>`;

/**
 * What a change needs before it has work to do on the member's own library, where the seeded
 * library gives it none: a thing made ready first (which may take the place of the seeded one in
 * the address), and what is sent where the body shared with the isolation test names nothing of
 * the member's own.
 */
interface AtWork {
  ready?: (alice: { id: string; cookie: string }, library: Seeded) => Promise<Partial<Seeded>>;
  body?: (library: Seeded) => unknown;
  text?: string | Uint8Array;
  query?: string;
  headers?: Record<string, string>;
  /** Before the change is made a second time, in the database. */
  again?: () => void;
  /** When both are made. */
  after?: () => void;
}
const inDeleted: AtWork["ready"] = async (alice, library) => {
  await call(`/items/${library.item}`, { method: "DELETE", cookie: alice.cookie });
  return {};
};
/** The seeded item as a video on YouTube. */
const aVideo: AtWork["ready"] = async (alice, library) => {
  await env.DB.prepare("UPDATE items SET type = 'video', url = ? WHERE user_id = ? AND id = ?")
    .bind(YOUTUBE, alice.id, library.item)
    .run();
  return {};
};
/** An item of the member's with a recording in its body. */
const withRecording: AtWork["ready"] = async (alice) => {
  const html = `<!doctype html><html lang="en"><head><title>A walk</title></head><body><article><h1>A walk</h1>
    ${"<p>This paragraph has words enough to be read as a part of an ordinary article.</p>".repeat(3)}
    <audio controls src="${RECORDING}"></audio>
    ${"<p>And this one follows the player, with words enough of its own to be kept.</p>".repeat(3)}</article></body></html>`;
  const saved = await call("/items", {
    method: "POST",
    cookie: alice.cookie,
    body: JSON.stringify({ url: `https://walks.example/${alice.id}`, html }),
  });
  const { id } = (await saved.json()) as { id: string };
  await drainQueue(PAGES);
  await settleBackground();
  return { item: id };
};
const LISTING = "https://quiet.example.com/writing";
/** A page with a list and no feed, and a model that writes the recipe to read it. */
const aListing = () => {
  const feeds = new StandInFeeds();
  feeds.pages[LISTING] = `<!doctype html><html><head><title>Writing</title></head><body><ul>
<li class="post"><a href="/a">First essay</a><time>December 3, 2026</time></li>
<li class="post"><a href="/b">Second essay</a></li></ul></body></html>`;
  useFeeds(feeds);
  const gateway = resetModels();
  const runner = gateway.runner;
  gateway.runner = async (model, body, workload, route) =>
    workload === "recipe"
      ? {
          choices: [
            {
              message: {
                role: "assistant",
                content: JSON.stringify({
                  entry: "li.post",
                  link: "a",
                  title: null,
                  date: "time",
                  summary: null,
                }),
              },
            },
          ],
          usage: { prompt_tokens: 3000, completion_tokens: 60 },
        }
      : runner(model, body, workload, route);
};
const PAPER = samplePaper();
const AT_WORK: Record<string, AtWork> = {
  // A question whose run fails is an error, so the model has an answer to give.
  webmcpAsk: {
    ready: async () => {
      answersPlainly();
      return {};
    },
    again: answersPlainly,
    after: () => faux.setResponses([]),
  },
  makeSource: {
    ready: async () => {
      aListing();
      return {};
    },
    body: () => ({ kind: "feed", settings: { address: LISTING } }),
    again: aListing,
    after: () => {
      useFeeds(new StandInFeeds());
      resetModels();
    },
  },
  updateFolder: {
    ready: async (alice, library) => {
      await env.DB.prepare("UPDATE sources SET folder = 'Blogs' WHERE user_id = ? AND id = ?")
        .bind(alice.id, library.source)
        .run();
      return {};
    },
    body: () => ({ folder: "Blogs", name: "Reading" }),
  },
  deleteItem: { ready: inDeleted },
  restoreItem: { ready: inDeleted },
  emptyDeleted: { ready: inDeleted },
  restoreCollection: {
    ready: async (alice, library) => {
      await call(`/collections/${library.collection}`, { method: "DELETE", cookie: alice.cookie });
      return {};
    },
  },
  savePlace: {
    ready: withRecording,
    body: () => ({ src: RECORDING, at: 300, duration: 1200 }),
  },
  requestBlockTranscript: { ready: withRecording, body: () => ({ src: RECORDING }) },
  requestTranscript: { ready: aVideo },
  requestVisualPass: { ready: aVideo },
  createCapture: {
    body: () => ({
      kind: "image",
      source: "https://example.com/picture.png",
      image: { mediaType: "image/png", data: PIXEL },
    }),
  },
  actOnCard: {
    ready: async (alice, library) => {
      await env.DB.prepare(
        "UPDATE cards SET kind = 'recommendation', data = ? WHERE user_id = ? AND id = ?",
      )
        .bind(JSON.stringify({ itemId: library.item }), alice.id, library.card)
        .run();
      return {};
    },
    body: () => ({ action: "read" }),
  },
  saveChatAnswer: {
    ready: async (alice, library) => {
      await env.DB.prepare("UPDATE chat_messages SET body = ? WHERE user_id = ? AND id = ?")
        .bind(`What is kept is found again [item:${library.item}].`, alice.id, library.chat)
        .run();
      return {};
    },
  },
  subscribe: {
    body: () => ({ kind: "feed", settings: { address: "https://fieldnotes.example.org/feed/" } }),
  },
  upload: {
    query: "?name=paper.pdf",
    text: PAPER,
    headers: { "Content-Type": "application/pdf", "Content-Length": String(PAPER.byteLength) },
  },
  importSources: { query: "?kind=feed", text: OPML, headers: { "Content-Type": "text/x-opml" } },
};

/** A stage that reads a page is given one, and a file it asks for is gone. */
const PAGES: StageDeps = {
  ...noFetch,
  fetchPage: async () =>
    article("A page for a stage", [`${CANARY} is read by a stage. `.repeat(30), "Second part."]),
  fetchFile: async () => new Response("gone", { status: 404 }),
};

/** An answer or a table's rows with what differs from one making to the next taken out. */
const unmade = (text: string) =>
  text
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<id>")
    .replace(/\b1[0-9]{12}\b/g, "<when>");

describe.skipIf(Boolean(env.STORE))("the library's reads, from a store", () => {
  it("gives every route of the contract one place", () => {
    const routes = ROUTES.filter((read) => !read.o.path.startsWith("/auth/"));
    expect(
      routes.filter((read) => read.place === null && !(read.name in NOT_YET)).map((r) => r.name),
      "a new route goes into IN_STORE, AT_REGISTER or NOT_YET",
    ).toEqual([]);
    expect(routes.filter((read) => read.place !== null && read.name in NOT_YET)).toEqual([]);
    // Every line of the door's lists is a route of the contract.
    const named = new Set(routes.map((read) => read.name.replace(/\{(\w+)\}/g, ":$1")));
    expect([...IN_STORE, ...AT_REGISTER].filter((route) => !named.has(route))).toEqual([]);
  });

  it("answers each read from a store as the database did, and reaches no other place", async () => {
    const alice = await createUser("Alice, read both ways");
    const library = await seed(alice);
    const address = (read: (typeof READS)[number]) =>
      `${pathFor(read.o, library)}${QUERIES[read.o.path] ?? ""}`;
    const inStore = READS.filter((read) => read.place === "store");
    const atRegister = READS.filter((read) => read.place === "register");
    expect(inStore.length).toBe(IN_STORE.filter((route) => route.startsWith("GET ")).length);

    // From the database, hearing each statement: a read the store answers reaches no table of
    // another place, and one that stays with the register no table of a store.
    let reading = "";
    const strayed: string[] = [];
    const heard = counting(testEnv.DB, (sql) => {
      const place = READS.find((read) => read.name === reading)?.place;
      for (const name of tablesIn(sql)) {
        const table = PLACE[name];
        if (table === undefined) continue;
        if (reading.replace(/\{(\w+)\}/g, ":$1") in WITH_REGISTER && table !== "store") continue;
        if ((place === "store") !== (table === "store")) strayed.push(`${reading}: ${name}`);
      }
    });
    const before = new Map<string, string>();
    // Once unheard: the first call fills what the Worker keeps in memory (the session).
    // And the Encyclopedia's home gives each Topic its page, which an item's Topics then name.
    await call("/shelves", { cookie: alice.cookie });
    await call("/encyclopedia", { cookie: alice.cookie });
    for (const read of [...inStore, ...atRegister]) {
      reading = read.name;
      const response = await call(address(read), { cookie: alice.cookie }, {
        ...testEnv,
        DB: heard.db,
      } as typeof testEnv);
      before.set(read.name, await said(response));
      await settleBackground();
    }
    expect([...new Set(strayed)]).toEqual([]);
    const answered = [...before].filter(([, answer]) => answer.startsWith("200 "));
    expect(answered.length).toBeGreaterThan(40);

    // The same library, moved: the store answers what the database did.
    expect(await moveToStore(alice.id)).toBeGreaterThan(20);
    const differs: string[] = [];
    for (const read of inStore) {
      refusals.length = 0;
      const search = read.name === "GET /search";
      const answer = await said(await call(address(read), { cookie: alice.cookie }));
      const now = search ? unranked(answer) : answer;
      const was = search ? unranked(before.get(read.name) ?? "{}") : (before.get(read.name) ?? "");
      if (refusals.length > 0)
        differs.push(`${read.name}: the store refused ${refusals.join(", ")}`);
      if (now !== was) {
        let at = 0;
        while (at < now.length && now[at] === was[at]) at++;
        differs.push(
          `${read.name}\n  was …${was.slice(Math.max(0, at - 60), at + 120)}\n  is  …${now.slice(Math.max(0, at - 60), at + 120)}`,
        );
      }
      await settleBackground();
    }
    expect(differs).toEqual([]);
    // The register's reads go on as they did, and the rest wait.
    for (const read of atRegister)
      expect((await call(address(read), { cookie: alice.cookie })).status, read.name).toBe(
        Number(before.get(read.name)?.slice(0, 3)),
      );
    for (const name of Object.keys(NOT_YET).filter((route) => route.startsWith("GET "))) {
      const read = READS.find((r) => r.name === name);
      if (!read) throw new Error(`${name} is no read of the contract`);
      expect((await call(address(read), { cookie: alice.cookie })).status, name).toBe(503);
    }
  });
});

/** Every row of a member's library, a table at a time, as a store or the database holds it. */
async function keptIn(
  rows: (sql: string) => Promise<Record<string, unknown>[]>,
): Promise<Record<string, string[]>> {
  const kept: Record<string, string[]> = {};
  for (const table of tablesOf("store")) {
    // The keys a repeat is told by are made for one request, and this test sends none.
    if (table === "idempotency_keys") continue;
    kept[table] = (await rows(table))
      .map((row) =>
        unmade(
          JSON.stringify(row, (_key, value) =>
            value instanceof ArrayBuffer || ArrayBuffer.isView(value) || Array.isArray(value)
              ? "<bytes>"
              : value,
          ),
        ),
      )
      .sort();
  }
  return kept;
}

describe.skipIf(Boolean(env.STORE))("the library's changes, in a store", () => {
  const inStore = CHANGES.filter((change) => change.place === "store");

  it("makes each change in a store as in the database, and reaches no other place", async () => {
    expect(inStore.length).toBe(IN_STORE.filter((route) => !route.startsWith("GET ")).length);
    const problems: string[] = [];
    const unchanged: string[] = [];
    const handed: string[] = [];
    /** Runs what was handed to the queue, and what that hands on, and says how each ended. */
    const staged = async () => {
      const outcomes = await drainQueue(PAGES);
      await settleBackground();
      return outcomes.map((outcome) => `${outcome.body.stage} ${outcome.result}`).join(", ");
    };
    for (const change of inStore) {
      // A library for each: a change may delete what the next one names.
      const alice = await createUser(`Alice, ${change.o.id} both ways`);
      const seeded = await seed(alice);
      const work = AT_WORK[change.o.id];
      const library = { ...seeded, ...(await work?.ready?.(alice, seeded)) };
      const shared = BODIES[change.o.id]?.(library);
      const sent = work?.text ?? (work?.body ? work.body(library) : (shared?.body ?? null));
      const send = (environment = testEnv) =>
        call(
          `${pathFor(change.o, library)}${work?.query ?? ASKED[change.o.id]?.(library) ?? ""}`,
          {
            method: change.o.method.toUpperCase(),
            cookie: alice.cookie,
            ...(work?.headers ? { headers: work.headers } : {}),
            ...(sent !== null
              ? {
                  body:
                    typeof sent === "string" || sent instanceof Uint8Array
                      ? sent
                      : JSON.stringify(sent),
                }
              : {}),
          },
          environment,
        );
      const answer = async (response: Response) =>
        `${response.status} ${unmade(await response.text())}`;
      const flag = async (to: "own" | "shared") => {
        await env.DB.prepare("UPDATE users SET store = ? WHERE id = ?").bind(to, alice.id).run();
        forgetSessions();
      };

      const fromDatabase = (table: string) =>
        env.DB.prepare(`SELECT * FROM ${table} WHERE user_id = ?`)
          .bind(alice.id)
          .all<Record<string, unknown>>()
          .then((all) => all.results);
      const was = JSON.stringify(await keptIn(fromDatabase));

      // In the store first, on a copy: the database still holds the library as it was.
      await moveToStore(alice.id);
      const asksRegister = change.name.replace(/\{(\w+)\}/g, ":$1") in WITH_REGISTER;
      refusals.length = 0;
      queued.length = 0;
      const there = await answer(await send());
      await settleBackground();
      // What the change handed to the queue is done before the rows are read: the stages work
      // where the library is, so they are held to the database's as the change itself is.
      const stagesThere = await staged();
      if (refusals.length > 0)
        problems.push(`${change.name}: the store refused ${refusals.join(", ")}`);
      const store = storeOf(env, alice.id);
      const inTheStore = await keptIn(async (table) => {
        const asked: { rows?: unknown[]; failed?: string } = await store.statements(alice.id, [
          { sql: `SELECT * FROM ${table} WHERE user_id = ?`, values: [alice.id] },
        ]);
        if (asked.failed !== undefined) throw new Error(asked.failed);
        const [all] = (asked.rows ?? []) as { results: Record<string, unknown>[] }[];
        return all?.results ?? [];
      });

      // Then in the database, hearing each statement.
      await flag("shared");
      await call("/shelves", { cookie: alice.cookie });
      const strayed = new Set<string>();
      const heard = counting(testEnv.DB, (sql) => {
        for (const name of tablesIn(sql))
          if (PLACE[name] !== undefined && PLACE[name] !== "store" && !asksRegister)
            strayed.add(name);
      });
      work?.again?.();
      const here = await answer(await send({ ...testEnv, DB: heard.db } as typeof testEnv));
      await settleBackground();
      const stagesHere = await staged();
      const inTheDatabase = await keptIn(fromDatabase);
      work?.after?.();
      if (JSON.stringify(inTheStore) === was) unchanged.push(change.name);
      if (stagesThere !== stagesHere)
        problems.push(`${change.name}: stages\n  there ${stagesThere}\n  here  ${stagesHere}`);
      if (stagesHere) handed.push(`${change.name}: ${stagesHere}`);

      if (strayed.size > 0) problems.push(`${change.name}: reaches ${[...strayed].join(", ")}`);
      if (!here.startsWith("2"))
        problems.push(`${change.name}: was not measured at work, it answered ${here.slice(0, 80)}`);
      if (there !== here)
        problems.push(
          `${change.name}: answered\n  there ${there.slice(0, 300)}\n  here  ${here.slice(0, 300)}`,
        );
      for (const [table, rows] of Object.entries(inTheDatabase)) {
        const others = inTheStore[table] ?? [];
        if (JSON.stringify(rows) === JSON.stringify(others)) continue;
        const only = (a: string[], b: string[]) => a.filter((row) => !b.includes(row));
        problems.push(
          `${change.name}: ${table} differs\n  only there ${only(others, rows).join(" | ").slice(0, 400)}\n  only here  ${only(rows, others).join(" | ").slice(0, 400)}`,
        );
      }
    }
    expect(problems).toEqual([]);
    // The stages that ran in a store, each to its end, as they did in the database.
    const SAVED = "snapshot ack, extract ack, enrich ack";
    expect(handed).toEqual([
      `POST /items: ${SAVED}`,
      `POST /uploads: ${SAVED}`,
      // A recording in a body, a video's own transcript (and the summary after it), its frames.
      "POST /items/{id}/media/transcript: media ack",
      "POST /items/{id}/transcript: transcribe ack, enrich ack",
      "POST /items/{id}/visual-pass: visual ack",
      "POST /items/{id}/enrich: enrich ack",
      // A highlight is linked to the rest of the library, a note indexed.
      "POST /items/{id}/highlights: connect ack",
      "POST /items/{id}/captures: connect ack",
      "POST /notes: index ack",
      "PATCH /notes/{id}: index ack",
      "DELETE /notes/{id}: index ack",
      "POST /sources: check ack",
      "POST /sources/check: check ack",
      "POST /sources/import: check ack",
      "POST /sources/{id}/check: check ack",
      `POST /entries/{id}/save: ${SAVED}`,
      `POST /acquisitions/{id}/accept: ${SAVED}`,
      `POST /webmcp/items: ${SAVED}`,
      "POST /webmcp/items/{id}/highlights: connect ack",
      "POST /webmcp/items/{id}/notes: index ack",
    ]);
    // The comparison is of something: every change left the store other than it was, but these.
    expect(unchanged).toEqual([
      // It looks at addresses and keeps nothing.
      "POST /links/check",
      // A share takes the place of the one the library had: the same row but for its id and time.
      "POST /items/{id}/report",
      // The recording's file is gone, so no transcript is kept, and the job is the one its save
      // left: the same row but for its time.
      "POST /items/{id}/media/transcript",
      // Its body names the Collection the item is in already.
      "PUT /items/{id}/collections",
      // It looks at an address and keeps nothing.
      "POST /sources/discover",
      // The feed it makes is kept by the feeds Worker, for everybody.
      "POST /sources/make",
      // Its body sets what the source has already.
      "PATCH /sources/{id}",
      // The seeded pitch has its draft, which is the answer: one that has none is asked for in
      // `librarian-store.test.ts`.
      "POST /pitches/{id}/draft",
    ]);
  }, 300_000);

  it("gives the whole environment only to what is named, in any branch of a store's change", () => {
    // The comparison above takes one branch of each handler, the one the test's library leads
    // to. So each handler is read as well: it may use the store, the bucket, the vectors and the
    // queue (whose stages work where the library is), and give the whole environment only to
    // what is named here, with what that does with it.
    // The member's Librarian is found from the register (`agentRuntime`), and its runs and tools
    // work where the library is (`librarian-store.test.ts`).
    const ASKS: Record<string, string> = {
      "POST /chat": "the message goes to the member's Librarian",
      "POST /webmcp/ask": "the question goes to the member's Librarian",
      "POST /pitches/:id/draft": "a pitch with no draft yet asks the member's Librarian for one",
    };
    const SAVING =
      "savingRefused asks the minute's limit, a binding, and the save hands its item to the queue";
    const WHOLE: Record<string, string> = {
      "POST /items": SAVING,
      "POST /entries/:id/save": SAVING,
      "POST /acquisitions/:id/accept": SAVING,
      "POST /webmcp/items": SAVING,
      "DELETE /notes/:id": "indexNoteLater hands the note to the queue, to take its vector away",
      "POST /sources/:id/check": "queueCheck hands the source to the queue",
      "POST /sources/check": "queueChecks hands the sources to the queue",
      "POST /sources/import": "queueChecks hands the new sources to the queue",
      "POST /sources/discover": "checksWithin asks the minute's limit, a binding",
      "POST /links/check": "checksWithin asks the minute's limit, a binding",
      "POST /uploads": SAVING,
      "DELETE /items/:id": "a permanent deletion takes the item's files and vectors away",
      "POST /deleted/empty": "each permanent deletion takes its item's files and vectors away",
      "POST /items/:id/media/transcript":
        "savingRefused asks the minute's limit, a binding, and the recording is handed to the queue",
      "POST /items/:id/transcript": "sendTranscribe hands the item to the queue",
      "POST /items/:id/visual-pass": "queueVisualPass hands the item to the queue",
      "POST /items/:id/captures":
        "createCapture keeps the picture in the bucket and hands the capture to the queue",
      "POST /sources": "queueCheck hands the new source to the queue",
      "POST /sources/make":
        "checksWithin asks the minute's limit; makeSource asks the feeds Worker, which is told no member, and a model whose ledger and day's count find the register (registerOf)",
      "POST /cards/:id/act":
        "a card's action may save (the minute's limit, the queue) or subscribe (the queue)",
      "POST /activity/:id/undo":
        "an undo that brings a page back embeds it again: the vectors, and a model whose ledger finds the register (registerOf)",
      ...ASKS,
      "PUT /items/:id/shelf":
        "queueVisualPass and queueBodyWork hand the item to the queue, for what plays and shows in it",
      "POST /items/:id/highlights":
        "the highlight is handed to the queue, to be indexed and linked",
      "POST /notes": "indexNoteLater hands the note to the queue",
      "PATCH /items/:id": "enrichNow hands an item that may be read again to the queue",
      "POST /items/:id/enrich": "enrichNow hands the item to the queue",
      "PATCH /notes/:id": "indexNoteLater hands the note to the queue",
      "POST /pages/:id/revisions/:revision/restore":
        "the page is embedded again: the vectors, and a model whose ledger finds the register (registerOf)",
      "POST /pages/:id/comments": "askAboutComment asks the member's Librarian to answer",
      "POST /comments/:id/replies": "askAboutComment asks the member's Librarian to answer",
      "POST /webmcp/items/:id/highlights": "AssistantActions hands the highlight to the queue",
      "POST /webmcp/items/:id/notes": "AssistantActions hands the note to the queue",
      "POST /webmcp/pages/:id/comments": "AssistantActions asks the member's Librarian to answer",
    };
    const source = SOURCES["../src/index.ts"] ?? "";
    const problems: string[] = [];
    for (const change of inStore) {
      const route = change.name.replace(/\{(\w+)\}/g, ":$1");
      const [method, path] = route.split(" ") as [string, string];
      // The page's own tools are routes of their own file, under `/webmcp`.
      const [file, app, at] = path.startsWith("/webmcp/")
        ? [SOURCES["../src/webmcp.ts"] ?? "", "webmcp", path.slice("/webmcp".length)]
        : [source, "api", path];
      const from = file.indexOf(`${app}.${method.toLowerCase()}("${at}"`);
      if (from < 0) {
        problems.push(`${route}: its handler was not found`);
        continue;
      }
      const next = file.indexOf(`\n${app}.`, from + 1);
      const handler = file.slice(from, next < 0 ? undefined : next);
      const env = [...handler.matchAll(/c\.env\b(?:\.(\w+))?/g)].map((m) => m[1] ?? "whole");
      const beyond = env.filter((name) => !["DB", "SNAPSHOTS", "VECTORS", "INGEST"].includes(name));
      if (/agentRuntime|librarianOf|modelsWith/.test(handler) && !(route in ASKS))
        problems.push(`${route}: names the Librarian or a model`);
      // A helper given the request's context has the environment with it.
      if (/[(,]\s*c\s*[,)]/.test(handler.replace(/\(c\) =>/g, ""))) beyond.push("its context");
      if (beyond.length > 0 && !(route in WHOLE))
        problems.push(`${route}: uses ${[...new Set(beyond)].join(", ")} of the environment`);
    }
    expect(problems).toEqual([]);
    expect(Object.keys(WHOLE).filter((route) => !IN_STORE.includes(route as never))).toEqual([]);
  });

  it("reaches the bucket and the vectors from a store, where a change deletes there", async () => {
    // A store is given the Worker's own bindings, so what a change does outside the tables it
    // does from there as well: a capture's picture goes with its highlight.
    const alice = await createUser("Alice, a capture in a store");
    const library = await seed(alice);
    const key = `captures/${alice.id}/${library.item}/${library.highlight}.png`;
    await env.SNAPSHOTS.put(key, new Uint8Array([1, 2, 3]));
    await env.DB.prepare(
      "UPDATE highlights SET kind = 'image', media_key = ?, media_type = 'image/png' WHERE user_id = ? AND id = ?",
    )
      .bind(key, alice.id, library.highlight)
      .run();
    const vector = vectorId("highlight", library.highlight);
    await vectors.upsert([{ id: vector, values: [1], namespace: alice.id }]);
    await moveToStore(alice.id);
    const shown = await call(`/highlights/${library.highlight}/media`, { cookie: alice.cookie });
    expect(shown.status).toBe(200);
    expect(new Uint8Array(await shown.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));

    const removed = await call(`/highlights/${library.highlight}`, {
      method: "DELETE",
      cookie: alice.cookie,
    });
    expect(removed.status).toBe(204);
    await settleBackground();
    expect(await env.SNAPSHOTS.head(key)).toBeNull();
    // And its vector, from the index the store was given.
    expect(vectors.vectors.has(`${alice.id}|${vector}`)).toBe(false);
    expect(
      (await call(`/highlights/${library.highlight}/media`, { cookie: alice.cookie })).status,
    ).toBe(404);
  });

  it("leaves a change that waits unanswered, and the register's with the register", async () => {
    const alice = await createUser("Alice, changes that wait");
    const library = await seed(alice);
    await moveToStore(alice.id);
    const status = async (change: (typeof CHANGES)[number]) => {
      const sent = BODIES[change.o.id]?.(library);
      const response = await call(
        `${pathFor(change.o, library)}${ASKED[change.o.id]?.(library) ?? ""}`,
        {
          method: change.o.method.toUpperCase(),
          cookie: alice.cookie,
          ...(sent && sent.body !== null ? { body: JSON.stringify(sent.body) } : {}),
        },
      );
      // The door's own answer, told from a route's by its words.
      return (await response.text()).includes(NOT_MOVED) ? "not ready" : "answered";
    };
    for (const change of CHANGES.filter((c) => c.name in NOT_YET))
      expect(await status(change), change.name).toBe("not ready");
    for (const change of CHANGES.filter((c) => c.place === "register"))
      expect(await status(change), change.name).toBe("answered");
    // An address with no route is not found, as for a member whose library is in the database.
    const nowhere = await call("/no/such/place", { cookie: alice.cookie });
    expect(nowhere.status).toBe(404);
    await settleBackground();
    queued.length = 0;
  });

  it("opens no change to the staging trial's header", async () => {
    const carol = await createUser("Carol, trying a change");
    const library = await seed(carol);
    const before = await call("/collections", { cookie: carol.cookie });
    const made = await call("/collections", {
      method: "POST",
      cookie: carol.cookie,
      headers: { [TRIAL_HEADER]: "1" },
      body: JSON.stringify(BODIES.createCollection?.(library).body),
    });
    expect(made.status).toBeLessThan(300);
    // Kept in the database, where her library is.
    const after = await call("/collections", { cookie: carol.cookie });
    expect((await after.text()).length).toBeGreaterThan((await before.text()).length);
  });
});

describe.skipIf(Boolean(env.STORE))("a library reached from outside its store", () => {
  it("is the shared database until the library is the member's own", async () => {
    const user = await createUser("Still shared");
    expect(libraryOf(env, user.id, "shared")).toBe(env.DB);
    // On its way (#560): still the shared database, closed to a change of the library.
    const moving = libraryOf(env, user.id, "moving");
    expect(isClosed(moving)).toBe(true);
    expect(
      await moving.prepare("SELECT store FROM users WHERE id = ?").bind(user.id).first("store"),
    ).toBe("shared");
    expect(libraryOf(env, user.id, "own")).not.toBe(env.DB);
  });

  it("runs the library's own code on a store, a call for each statement", async () => {
    const alice = await ownMember("Alice's page, from outside");
    const db = libraryOf(env, alice.id, "own");
    // The library's code, written for D1, on the store from the Worker.
    const item = await new Library(db, alice.id).getItem(alice.itemId);
    expect(item?.title).toBe("Alice's page, from outside");
    expect(await new Library(env.DB, alice.id).getItem(alice.itemId)).toBeNull();
    // A change, and what D1 says of one.
    const changed = await db
      .prepare("UPDATE items SET title = ? WHERE user_id = ? AND id = ?")
      .bind("Renamed", alice.id, alice.itemId)
      .run();
    expect(changed.meta.changes).toBe(1);
    expect(
      await db.prepare("SELECT title FROM items WHERE id = ?").bind(alice.itemId).first("title"),
    ).toBe("Renamed");
    expect(
      await db.prepare("SELECT id, title FROM items WHERE id = ?").bind(alice.itemId).raw(),
    ).toEqual([[alice.itemId, "Renamed"]]);
    expect(
      await db
        .prepare("SELECT title FROM items WHERE id = ?")
        .bind(alice.itemId)
        .raw({ columnNames: true }),
    ).toEqual([["title"], ["Renamed"]]);
  });

  it("books a save in the register's ledger and makes its item in the store", async () => {
    const alice = await ownMember("Alice saves, from outside");
    const db = libraryOf(env, alice.id, "own");
    const booked = async () =>
      (
        await env.DB.prepare(
          "SELECT COUNT(*) AS n FROM usage WHERE user_id = ? AND workload = 'save'",
        )
          .bind(alice.id)
          .first<{ n: number }>()
      )?.n;
    const items = async (where: D1Database) =>
      (
        await where
          .prepare("SELECT COUNT(*) AS n FROM items WHERE user_id = ?")
          .bind(alice.id)
          .first<{ n: number }>()
      )?.n;
    expect([await booked(), await items(db), await items(env.DB)]).toEqual([0, 1, 0]);

    const item = await new Library(db, alice.id).createItem("https://example.com/saved-in-a-store");
    expect((await new Library(db, alice.id).getItem(item.id))?.url).toBe(item.url);
    // The line is in the register and the item in the store, each once and nowhere else.
    expect([await booked(), await items(db), await items(env.DB)]).toEqual([1, 2, 0]);
    const inStore: { rows?: unknown[]; failed?: string } = await storeOf(env, alice.id).statements(
      alice.id,
      [{ sql: "SELECT COUNT(*) AS n FROM jobs WHERE item_id = ?", values: [item.id] }],
    );
    expect(inStore.rows).toEqual([expect.objectContaining({ results: [{ n: 1 }] })]);

    // An item that is not made gives its hold back.
    await expect(
      new Library(db, alice.id).createItem("https://example.com/not-made", {
        extra: () => [db.prepare("UPDATE items SET no_such_column = 1")],
      }),
    ).rejects.toThrow(/D1_ERROR/);
    expect([await booked(), await items(db)]).toEqual([1, 2]);
    // So does one whose statements could not even be made.
    await expect(
      new Library(db, alice.id).createItem("https://example.com/not-made-either", {
        extra: () => {
          throw new Error("no statement");
        },
      }),
    ).rejects.toThrow("no statement");
    expect([await booked(), await items(db)]).toEqual([1, 2]);

    // The day is the register's: full there, nothing is made in the store.
    await withPortalSetting("daily_saves", "1", async () => {
      await expect(
        new Library(db, alice.id).createItem("https://example.com/one-too-many"),
      ).rejects.toBeInstanceOf(DayFull);
    });
    expect([await booked(), await items(db)]).toEqual([1, 2]);
  });

  it("keeps the hold of a save whose item was made though its answer was lost", async () => {
    const dave = await createUser("Dave, an answer lost");
    // The batch is kept, and then its answer fails on the way back, as a call to a store can.
    const lossy = new Proxy(env.DB, {
      get(target, key) {
        if (key === "batch")
          return async (statements: D1PreparedStatement[]) => {
            await target.batch(statements);
            throw new Error("the answer was lost");
          };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await expect(
      new Library(lossy, dave.id).createItem("https://example.com/made-all-the-same"),
    ).rejects.toThrow("the answer was lost");
    const count = (sql: string) =>
      env.DB.prepare(sql)
        .bind(dave.id)
        .first<{ n: number }>()
        .then((row) => row?.n);
    expect(await count("SELECT COUNT(*) AS n FROM items WHERE user_id = ?")).toBe(1);
    expect(
      await count("SELECT COUNT(*) AS n FROM usage WHERE user_id = ? AND workload = 'save'"),
    ).toBe(1);
  });

  it("holds the day's saves to their number when they are made at once", async () => {
    const carol = await createUser("Carol saves at once");
    await withPortalSetting("daily_saves", "3", async () => {
      const library = new Library(env.DB, carol.id);
      const made = await Promise.allSettled(
        [1, 2, 3, 4, 5, 6].map((n) => library.createItem(`https://example.com/at-once-${n}`)),
      );
      expect(made.filter((save) => save.status === "fulfilled").length).toBe(3);
      for (const save of made)
        if (save.status === "rejected") expect(save.reason).toBeInstanceOf(DayFull);
    });
    const kept = await env.DB.prepare("SELECT COUNT(*) AS n FROM items WHERE user_id = ?")
      .bind(carol.id)
      .first<{ n: number }>();
    expect(kept?.n).toBe(3);
  });

  it("makes a batch one transaction in the store", async () => {
    const alice = await ownMember("Alice's batch");
    const db = libraryOf(env, alice.id, "own");
    const title = () =>
      db.prepare("SELECT title FROM items WHERE id = ?").bind(alice.itemId).first("title");
    const rename = (to: string) =>
      db.prepare("UPDATE items SET title = ? WHERE id = ?").bind(to, alice.itemId);
    const [first, second] = await db.batch([rename("One"), rename("Two")]);
    expect([first?.meta.changes, second?.meta.changes]).toEqual([1, 1]);
    expect(await title()).toBe("Two");
    // The second statement fails, so the first is undone.
    await expect(
      db.batch([rename("Three"), db.prepare("UPDATE items SET no_such_column = 1")]),
    ).rejects.toThrow(/D1_ERROR/);
    expect(await title()).toBe("Two");
  });

  it("refuses the register's tables, and another member's store", async () => {
    const alice = await ownMember("Alice's, guarded from outside");
    const bob = await createUser("Bob outside");
    const db = libraryOf(env, alice.id, "own");
    expect(() => db.prepare("SELECT name FROM users WHERE id = ?")).toThrow(/users is not in/);
    // The store checks for itself too, whatever a caller sends.
    expect(
      await storeOf(env, alice.id).statements(alice.id, [
        { sql: "SELECT name FROM users WHERE id = ?", values: [alice.id] },
      ]),
    ).toEqual({ failed: expect.stringMatching(/users is not in/) });
    // A store runs nothing in another member's name.
    expect(
      await storeOf(env, alice.id).statements(bob.id, [
        { sql: "SELECT id FROM items", values: [] },
      ]),
    ).toEqual({ failed: "D1_ERROR: not this member's store" });
  });

  it("finds the Librarian where the library is", () => {
    // The local runtime has no jurisdictions, so this is shown on a stand-in for the binding.
    const asked: string[] = [];
    const namespace = (place: string) => ({
      jurisdiction(name: string) {
        return namespace(name);
      },
      idFromName: (name: string) => name,
      get(id: string) {
        asked.push(`${place}: ${id}`);
        return {};
      },
    });
    const LIBRARIAN = namespace("anywhere") as unknown as Env["LIBRARIAN"];
    for (const ENVIRONMENT of ["staging", "production"] as const) {
      asked.length = 0;
      for (const flag of ["shared", "moving", "own"] as const)
        librarianOf({ LIBRARIAN, ENVIRONMENT }, "m", flag);
      // While a library is moving it is still in the database, and so is its Librarian.
      expect(asked).toEqual(["anywhere: m", "anywhere: m", "eu: m"]);
    }
    asked.length = 0;
    librarianOf({ LIBRARIAN, ENVIRONMENT: "local" }, "m", "own");
    expect(asked).toEqual(["anywhere: m"]);
  });

  it("empties the Librarian's memory in both places, for an account whose library moved", async () => {
    const due = async (flag: "shared" | "moving" | "own") => {
      const user = await createUser(`Removed while ${flag}`);
      await env.DB.prepare(
        "UPDATE users SET store = ?1, paused_at = ?2, removal_at = ?2 WHERE id = ?3",
      )
        .bind(flag, Date.now() - 1, user.id)
        .run();
      return user.id;
    };
    const ids = { shared: await due("shared"), moving: await due("moving"), own: await due("own") };
    // A binding that says where each Librarian was asked to forget: staging has jurisdictions.
    const asked: string[] = [];
    const namespace = (place: string, real: Env["LIBRARIAN"]) => ({
      jurisdiction: (name: string) => namespace(name, real),
      idFromName: (name: string) => real.idFromName(name),
      get: (id: DurableObjectId) => ({
        forget: (userId: string) => {
          asked.push(`${place}: ${userId}`);
          return real.get(id).forget(userId);
        },
      }),
    });
    const LIBRARIAN = namespace(
      "beside the database",
      env.LIBRARIAN,
    ) as unknown as Env["LIBRARIAN"];
    // The store stays the local one: only the Librarian's place is under test.
    const local = { getByName: (name: string) => env.MEMBER_STORE.getByName(name) };
    const MEMBER_STORE = { ...local, jurisdiction: () => local } as unknown as Env["MEMBER_STORE"];
    await runRemovals({ ...testEnv, LIBRARIAN, MEMBER_STORE, ENVIRONMENT: "staging" });
    const of = (id: string) => asked.filter((line) => line.endsWith(id));
    expect(of(ids.shared)).toEqual([`beside the database: ${ids.shared}`]);
    expect(of(ids.moving)).toEqual([`beside the database: ${ids.moving}`]);
    expect(of(ids.own)).toEqual([`beside the database: ${ids.own}`, `eu: ${ids.own}`]);
    for (const id of Object.values(ids))
      expect(await env.DB.prepare("SELECT 1 FROM users WHERE id = ?").bind(id).first()).toBeNull();
  });

  it("reads where a library lives from the register", async () => {
    const alice = await ownMember("Alice, asked for");
    const bob = await createUser("Bob, asked for");
    expect(await storeFlag(env.DB, alice.id)).toBe("own");
    expect(await storeFlag(env.DB, bob.id)).toBe("shared");
    expect(await storeFlag(env.DB, "nobody")).toBe("shared");
  });

  it("is reached from the Librarian's object, which cannot read the store itself", async () => {
    const alice = await ownMember("Alice's page, for the Librarian");
    const librarian = env.LIBRARIAN.get(env.LIBRARIAN.idFromName(alice.id));
    const title = await runInDurableObject(librarian, async () => {
      const db = libraryOf(env, alice.id, "own");
      return (await new Library(db, alice.id).getItem(alice.itemId))?.title;
    });
    expect(title).toBe("Alice's page, for the Librarian");
  });
});

describe.skipIf(Boolean(env.STORE))("the door to a member's store", () => {
  it("answers a member whose library is their own from their store", async () => {
    const alice = await ownMember("Alice's own page");
    // Her library in the database is empty: what she is shown comes from the store.
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS n FROM items WHERE user_id = ?")
        .bind(alice.id)
        .first("n"),
    ).toBe(0);
    const item = await call(`/items/${alice.itemId}`, { cookie: alice.cookie });
    expect(item.status).toBe(200);
    expect(((await item.json()) as { title: string }).title).toBe("Alice's own page");
    const list = (await (await call("/items", { cookie: alice.cookie })).json()) as {
      items: { id: string }[];
    };
    expect(list.items.map((row) => row.id)).toEqual([alice.itemId]);
    // Its text is asked of the store too: there is none, and the store says so.
    expect((await call(`/items/${alice.itemId}/content`, { cookie: alice.cookie })).status).toBe(
      404,
    );
    const shelves = (await (await call("/shelves", { cookie: alice.cookie })).json()) as {
      all: number;
    };
    expect(shelves.all).toBe(1);
  });

  it("never lets another member's id reach a store", async () => {
    const alice = await ownMember("Alice's");
    const bob = await ownMember("Bob's");
    const carol = await createUser("Carol, whose library is in the database");
    // Her page by its id, asked by another member with a store, and by one without.
    expect((await call(`/items/${alice.itemId}`, { cookie: bob.cookie })).status).toBe(404);
    expect((await call(`/items/${alice.itemId}`, { cookie: carol.cookie })).status).toBe(404);
    // The header the door writes, sent by the caller, chooses nothing: the door writes it again.
    for (const who of [bob, carol]) {
      const forged = await call(`/items/${alice.itemId}`, {
        cookie: who.cookie,
        headers: { [MEMBER_HEADER]: alice.id },
      });
      expect(forged.status).toBe(404);
      const list = (await (
        await call("/items", { cookie: who.cookie, headers: { [MEMBER_HEADER]: alice.id } })
      ).json()) as { items: { id: string }[] };
      expect(list.items.map((row) => row.id)).not.toContain(alice.itemId);
    }
    // A store itself answers nobody but its member, whoever knocks.
    const direct = await storeOf(env, alice.id).fetch(
      new Request("https://api.test/items", { headers: { [MEMBER_HEADER]: bob.id } }),
    );
    expect(direct.status).toBe(403);
    const unnamed = await storeOf(env, alice.id).fetch(new Request("https://api.test/items"));
    expect(unnamed.status).toBe(403);
    // And without a session there is no door at all.
    expect((await call(`/items/${alice.itemId}`)).status).toBe(401);
    expect(
      (await call(`/items/${alice.itemId}`, { headers: { [MEMBER_HEADER]: alice.id } })).status,
    ).toBe(401);
  });

  it("answers nothing of a library from the database once it has moved", async () => {
    const alice = await ownMember("Moved");
    // A route that was given no place says so, and shows no empty library: every route has one
    // today, so this is a route of a later day, behind the same door.
    const later = new Hono<AppEnv>();
    later.use("*", async (c, next) => {
      c.set("userId", alice.id);
      c.set("store", "own");
      await next();
    });
    later.use("*", door);
    later.get("/shelves/of/a/later/day", (c) => c.json({ all: 0 }));
    const unplaced = await later.request("/shelves/of/a/later/day", {}, env);
    expect(unplaced.status).toBe(503);
    expect(await unplaced.json()).toEqual({ error: NOT_MOVED });
    expect((await later.request("/no/such/place", {}, env)).status).toBe(404);
    // A save is made in the store, and the database holds nothing of it.
    const save = await call("/items", {
      method: "POST",
      cookie: alice.cookie,
      body: JSON.stringify({ url: "https://example.com/new" }),
    });
    expect(save.status).toBe(202);
    queued.length = 0;
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS n FROM items WHERE user_id = ?")
        .bind(alice.id)
        .first("n"),
    ).toBe(0);
    expect(await (await call("/items", { cookie: alice.cookie })).text()).toContain(
      "https://example.com/new",
    );
    // What reads nothing of a library is answered as ever.
    const me = await call("/me", { cookie: alice.cookie });
    expect(((await me.json()) as { id: string }).id).toBe(alice.id);
  });

  it("changes the ways into an account, and closes it, for a member whose library is in a store", async () => {
    const alice = await ownMember("Stays herself");
    await passkeyChecked(alice.id);
    const said = async (path: string, method: string, body?: unknown) => {
      const response = await call(path, {
        method,
        cookie: alice.cookie,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return [response.status, await response.text()] as const;
    };
    // Each is answered by its own route: none with the door's words.
    const [options, challenge] = await said("/membership/passkeys/options", "POST");
    expect(options, challenge).toBe(200);
    const [address] = await said("/membership/email", "POST", {
      email: `stays-${alice.id}@example.com`,
    });
    expect(address).toBe(202);
    for (const [path, method] of [
      ["/membership/passkeys/verify", "POST"],
      ["/membership/passkeys/none", "DELETE"],
      ["/membership/google", "DELETE"],
    ] as const) {
      const [status, words] = await said(path, method, {});
      expect(status, path).toBeLessThan(500);
      expect(words, path).not.toContain(NOT_MOVED);
    }
    // Leaving closes the account in the register; the store is emptied when its time has come.
    const me = await env.DB.prepare("SELECT name FROM users WHERE id = ?")
      .bind(alice.id)
      .first<{ name: string }>();
    const [left, leaving] = await said("/membership/leave", "POST", { name: me?.name });
    expect(left, leaving).toBe(200);
    const account = await env.DB.prepare(
      "SELECT store, paused_by, removal_at FROM users WHERE id = ?",
    )
      .bind(alice.id)
      .first<{ store: string; paused_by: string; removal_at: number }>();
    expect(account).toMatchObject({ store: "own", paused_by: "member" });
    expect(account?.removal_at).toBe(JSON.parse(leaving).removalAt);
    // Its library is where it was, until then.
    const kept = await libraryOf(env, alice.id, "own")
      .prepare("SELECT COUNT(*) AS n FROM items WHERE user_id = ?")
      .bind(alice.id)
      .first<{ n: number }>();
    expect(kept?.n).toBe(1);
    await settleBackground();
  });

  it("gives every route it names one place", () => {
    for (const route of IN_STORE) {
      const [method, path] = route.split(" ") as [string, string];
      expect(placeOf(method, path.replace(/:\w+/g, "x")), route).toBe("store");
    }
    for (const route of AT_REGISTER) {
      const [method, path] = route.split(" ") as [string, string];
      expect(placeOf(method, path), route).toBe("register");
    }
    expect(placeOf("GET", "/items/x/content/more")).toBeNull();
    expect(placeOf("POST", "/membership/leaving")).toBeNull();
  });

  it("leaves a member whose library is in the database where they are", async () => {
    const carol = await createUser("Carol");
    const saved = await call("/items", {
      method: "POST",
      cookie: carol.cookie,
      body: JSON.stringify({ url: "https://example.com/carol" }),
    });
    expect(saved.status).toBeLessThan(300);
    const list = (await (await call("/items", { cookie: carol.cookie })).json()) as {
      items: { id: string }[];
    };
    expect(list.items).toHaveLength(1);
    // The trial's header asks for one answer from her store, which holds nothing: on staging
    // and locally only.
    const trial = await call("/items", { cookie: carol.cookie, headers: { [TRIAL_HEADER]: "1" } });
    expect(((await trial.json()) as { items: unknown[] }).items).toEqual([]);
    const production = { ...testEnv, ENVIRONMENT: "production" } as Env;
    const refused = await call(
      "/items",
      { cookie: carol.cookie, headers: { [TRIAL_HEADER]: "1" } },
      production,
    );
    expect(((await refused.json()) as { items: unknown[] }).items).toHaveLength(1);
    // It never opens a route the store does not answer: a change is still the database's.
    const leave = await call("/membership/leave", {
      method: "POST",
      cookie: carol.cookie,
      headers: { [TRIAL_HEADER]: "1" },
      body: "{}",
    });
    expect(leave.status).not.toBe(503);
    forgetSessions();
  });
});

describe("the assistant's tools, for a library in a store", () => {
  const service = new AssistantService(
    { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext,
    testEnv,
  );
  type Caller = { userId: string; clientId: string; clientName: string };
  type Seeded = Awaited<ReturnType<typeof seed>>;
  /** What an assistant reads of a library: asked of the store once the library is there. */
  const READS: Record<string, (c: Caller, a: Seeded) => Promise<unknown>> = {
    search: (c) => service.search(c.userId, { query: CANARY }),
    listItems: (c) => service.listItems(c.userId, {}),
    listTags: (c) => service.listTags(c.userId, {}),
    readItem: (c, a) => service.readItem(c.userId, { itemId: a.item }),
    readHighlights: (c, a) => service.readHighlights(c.userId, { itemId: a.item }),
    listCollections: (c) => service.listCollections(c.userId, {}),
    readPage: (c, a) => service.readPage(c.userId, { pageId: a.page }),
    listPages: (c) => service.listPages(c.userId, {}),
    readIndex: (c) => service.readIndex(c.userId),
    listAcquisitions: (c) => service.listAcquisitions(c.userId, {}),
    listCards: (c) => service.listCards(c.userId, {}),
    listSources: (c) => service.listSources(c.userId, {}),
    listEntries: (c, a) => service.listEntries(c.userId, { sourceId: a.source }),
  };
  /**
   * What an assistant changes, made where the library is: through the member's environment
   * (`memberEnv`), as a stage of the queue is, logged in the library's own activity log.
   */
  const CHANGES_MADE: Record<string, (c: Caller, a: Seeded) => Promise<unknown>> = {
    save: (c) => service.save(c, { url: "https://example.com/from-an-assistant" }),
    tag: (c, a) => service.tag(c, { itemId: a.item, tags: ["assistant"] }),
    highlight: (c, a) => service.highlight(c, { itemId: a.item, quote: "Paragraph 1" }),
    annotate: (c, a) => service.annotate(c, { target: "item", id: a.item, note: "A note" }),
    addToCollection: (c, a) => service.addToCollection(c, { itemId: a.item, collection: "New" }),
    commentOnPage: (c, a) =>
      service.commentOnPage(c, { pageId: a.page, kind: "question", body: "Why?" }),
    acceptAcquisition: (c, a) => service.acceptAcquisition(c, { acquisitionId: a.acquisition }),
    saveEntry: (c, a) => service.saveEntry(c, { entryId: a.entry }),
    subscribe: (c) =>
      service.subscribe(c, {
        kind: "feed",
        settings: { address: "https://fieldnotes.example.org/feed/" },
      }),
  };
  /** Not about a library: the sign-in hand-off and the two private helpers. */
  const NOT_LIBRARY = [
    "constructor",
    "signIn",
    "userActive",
    "connectionEnded",
    "userGone",
    "fetch",
    "actions",
  ];
  const HELPERS = ["library"];

  it("names every method of the service", () => {
    const methods = Object.getOwnPropertyNames(AssistantService.prototype).filter(
      (name) => !NOT_LIBRARY.includes(name) && !HELPERS.includes(name),
    );
    expect(methods.sort()).toEqual(
      [...Object.keys(READS), ...Object.keys(CHANGES_MADE), "ask"].sort(),
    );
  });

  it("reads a library in a store as it read it in the database", async () => {
    const alice = await createUser("Alice, with an assistant");
    const library = await seed(alice);
    await settleBackground();
    const caller = { userId: alice.id, clientId: "https://claude.ai/client", clientName: "Claude" };
    const before: Record<string, string> = {};
    for (const [name, read] of Object.entries(READS))
      before[name] = JSON.stringify(await read(caller, library));
    // The answers hold the library, or the comparison would hold nothing to nothing.
    expect(before.readItem).toContain(library.item);
    expect(before.readItem).not.toContain('"error"');
    expect(before.readPage).not.toContain('"error"');
    expect(JSON.parse(before.search as string).results.length).toBeGreaterThan(0);

    await moveToStore(alice.id);
    // Nothing of the library is read from the database any more: its rows there are emptied
    // of their words, so an answer that still came from it would differ.
    await env.DB.prepare("UPDATE items SET title = 'left behind' WHERE user_id = ?")
      .bind(alice.id)
      .run();
    const differs: string[] = [];
    for (const [name, read] of Object.entries(READS)) {
      refusals.length = 0;
      const answer = JSON.stringify(await read(caller, library));
      const now = name === "search" ? unranked(answer) : answer;
      const was = name === "search" ? unranked(before[name] ?? "{}") : before[name];
      if (now !== was) differs.push(`${name}: ${now.slice(0, 200)} was ${was?.slice(0, 200)}`);
      if (refusals.length > 0) differs.push(`${name}: the store refused ${refusals.join(", ")}`);
    }
    expect(differs).toEqual([]);
    forgetSessions();
  }, 120_000);

  it("asks the database for nothing of a library that moved, whoever asks", async () => {
    // The door covers the API's routes. This holds everybody else to it as well (the review of
    // PR 600): the database is heard, here and as the store's register, and no statement may
    // name a table of a library together with the id of a member whose library moved. The
    // Librarian's object has an environment of its own that a test cannot hear:
    // `librarian-store.test.ts` holds it, by a title only the store has.
    const alice = await createUser("Alice, moved, asked by everybody");
    const library = await seed(alice);
    await settleBackground();
    await moveToStore(alice.id);
    forgetSessions();
    const caller = { userId: alice.id, clientId: "https://claude.ai/client", clientName: "Claude" };
    let asking = "";
    const strayed = new Set<string>();
    const heard = counting(env.DB, undefined, (sql, values) => {
      if (!values.includes(alice.id)) return;
      for (const table of tablesIn(sql))
        if (PLACE[table] === "store") strayed.add(`${asking}: ${table}`);
    });
    const real = testEnv.DB;
    const worked: string[] = [];
    testEnv.DB = heard.db;
    useStoreBindings(() => ({
      AI: testEnv.AI,
      VECTORS: testEnv.VECTORS,
      INGEST: testEnv.INGEST,
      DB: heard.db,
    }));
    try {
      for (const read of ROUTES.filter((route) => route.o.method === "get")) {
        asking = read.name;
        const answer = await call(`${pathFor(read.o, library)}${QUERIES[read.o.path] ?? ""}`, {
          cookie: alice.cookie,
        });
        if (answer.status < 300) worked.push(asking);
        await answer.arrayBuffer();
      }
      for (const [name, read] of Object.entries(READS)) {
        asking = `the assistant's ${name}`;
        await read(caller, library);
        worked.push(asking);
      }
      for (const [name, change] of Object.entries(CHANGES_MADE)) {
        asking = `the assistant's ${name}`;
        await change(caller, library);
        worked.push(asking);
      }
      // What those changes handed to the queue, and what its stages hand on.
      asking = "a stage of the queue";
      const stages = await drainQueue(PAGES);
      await settleBackground();
      expect(stages.length).toBeGreaterThan(0);
      // Every step of the schedule, as the clock runs it.
      for (const job of JOB_NAMES) {
        asking = `the step ${job}`;
        await runJob(testEnv, job, false);
        worked.push(asking);
      }
      await drainQueue(PAGES);
      await settleBackground();
      // And the store's own look at its member's scheduled work.
      asking = "the store's alarm";
      await runInDurableObject(storeOf(env, alice.id), (store) => store.alarm());
    } finally {
      testEnv.DB = real;
      useStoreBindings(() => ({
        AI: testEnv.AI,
        VECTORS: testEnv.VECTORS,
        INGEST: testEnv.INGEST,
      }));
      forgetSessions();
    }
    expect([...strayed]).toEqual([]);
    // The asking was real: most reads answered, and every tool and step ran.
    expect(worked.length).toBeGreaterThan(60);
  }, 300_000);

  it("asks the Librarian of a member whose library is in a store", async () => {
    const alice = await createUser("Alice, whose assistant asks");
    await seed(alice);
    await settleBackground();
    const messages = (db: D1Database) =>
      db
        .prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE user_id = ?")
        .bind(alice.id)
        .first<number>("n");
    const before = await messages(env.DB);
    await moveToStore(alice.id);
    faux.setResponses([fauxAssistantMessage("One page, about keeping things.")]);
    const caller = { userId: alice.id, clientId: "https://claude.ai/client", clientName: "Claude" };
    const answer = await service.ask(caller, { question: "What did I save?" });
    expect(answer).toMatchObject({ answer: "One page, about keeping things." });
    // The question and its answer are in the member's Chat, which is in the store.
    expect(await messages(libraryOf(env, alice.id, "own"))).toBe((before ?? 0) + 2);
    expect(await messages(env.DB)).toBe(before);
    await settleBackground();
    forgetSessions();
  }, 60_000);

  it("changes a library in its store, and nothing of the copy the database has", async () => {
    const tables = ["items", "highlights", "notes", "activities", "page_comments", "collections"];
    const problems: string[] = [];
    for (const [name, change] of Object.entries(CHANGES_MADE)) {
      // A library for each: a change may use up what the next one names.
      const alice = await createUser(`Alice, whose assistant does ${name}`);
      const library = await seed(alice);
      await settleBackground();
      const caller = {
        userId: alice.id,
        clientId: "https://claude.ai/client",
        clientName: "Claude",
      };
      const rows = (db: D1Database) =>
        Promise.all(
          tables.map((table) =>
            db
              .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`)
              .bind(alice.id)
              .first<number>("n"),
          ),
        );
      await moveToStore(alice.id);
      const own = libraryOf(env, alice.id, "own");
      const [here, there] = [await rows(env.DB), await rows(own)];
      queued.length = 0;
      const answer = JSON.stringify(await change(caller, library));
      await settleBackground();
      await drainQueue(PAGES);
      await settleBackground();
      if (answer.includes('"error"')) problems.push(`${name}: ${answer}`);
      if (JSON.stringify(await rows(own)) === JSON.stringify(there))
        problems.push(`${name}: changed nothing in the store`);
      if (JSON.stringify(await rows(env.DB)) !== JSON.stringify(here))
        problems.push(`${name}: changed the database's copy`);
    }
    expect(problems).toEqual([]);
    forgetSessions();
  }, 240_000);
});
