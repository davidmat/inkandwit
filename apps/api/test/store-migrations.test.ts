import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { forgetSessions } from "../src/auth";
import { storeOf } from "../src/store/door";
import { STORE_BEHIND, useStoreBindings } from "../src/store/member-store";
import { moveOrder } from "../src/store/moves";
import { libraryOf } from "../src/store/remote";
import { StoreBehind, standInFor, upToDate, useStoreMigrations } from "../src/store/schema";
import { STORE_MIGRATIONS } from "../src/store/schema.gen";
import pinnedText from "./fixtures/filled-store.json?raw";
import { call, createUser, settleBackground, testEnv } from "./helpers";
import { CANARY, type Library, seed } from "./isolation-seed";
import { emptyStore, moveToStore } from "./store-copy";

/**
 * A migration is tried on a store that holds a library (#814). The libraries are in stores, so
 * the deploy's run on the database meets empty tables and says nothing about rows: each store
 * would be the first to try it, when its member comes.
 *
 * `fixtures/filled-store.json` is a whole library as a store held it at one migration. Every
 * later one is applied to it here. It is made again with `pnpm --filter @library/api store-pin`,
 * now and then and never to get a red test green: what was made with a migration is no trial of it.
 */
interface Pinned {
  /** The last migration the rows were kept under. */
  migration: string;
  member: string;
  library: Pick<Library, "item" | "page">;
  /** By table, in the order they are filled; the first value of a row is its number. */
  tables: { name: string; columns: string[]; rows: Value[][] }[];
}
type Value = string | number | null | { hex: string };

const MEMBER = "the-pinned-member";
const hex = (bytes: ArrayBuffer) =>
  [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
const bytes = (text: string) =>
  new Uint8Array((text.match(/../g) ?? []).map((pair) => Number.parseInt(pair, 16))).buffer;

const bindings = () => ({ AI: testEnv.AI, VECTORS: testEnv.VECTORS, INGEST: testEnv.INGEST });

/** Puts the pinned library into a store made as it was then. Its rows name `member`. */
function fill(storage: DurableObjectStorage, pinned: Pinned, member: string): void {
  upToDate(
    storage,
    STORE_MIGRATIONS.filter((migration) => migration.name <= pinned.migration),
  );
  standInFor(storage, member);
  for (const { name, columns, rows } of pinned.tables)
    for (const row of rows)
      storage.sql.exec(
        `INSERT INTO ${name} (rowid, ${columns.join(", ")}) VALUES (${row.map(() => "?").join(", ")})`,
        ...row.map((value) =>
          typeof value === "object" && value !== null ? bytes(value.hex) : value,
        ),
      );
}

/** The object wakes again, as after a deploy. */
const asleep = (member: string) =>
  runInDurableObject(storeOf(env, member), (store) => {
    (store as unknown as { awake: boolean }).awake = false;
  });

describe.skipIf(Boolean(env.STORE))("a migration on a store that holds a library", () => {
  const members: string[] = [];
  afterEach(async () => {
    useStoreMigrations();
    vi.restoreAllMocks();
    for (const member of members.splice(0)) await emptyStore(member);
    useStoreBindings(null);
  });
  /** A member of this test database whose store holds the pinned library. */
  async function holder(name: string) {
    const user = await createUser(name);
    members.push(user.id);
    const pinned = JSON.parse(pinnedText.replaceAll(MEMBER, user.id)) as Pinned;
    await runInDurableObject(storeOf(env, user.id), (_store, state) =>
      fill(state.storage, pinned, user.id),
    );
    await env.DB.prepare("UPDATE users SET store = 'own' WHERE id = ?").bind(user.id).run();
    forgetSessions();
    useStoreBindings(bindings);
    return { ...user, pinned };
  }

  it.runIf(Boolean(env.PIN))("is given a library to try on", async () => {
    const user = await createUser("Pinned");
    const library = await seed(user);
    await settleBackground();
    await moveToStore(user.id);
    members.push(user.id);
    const pinned = await runInDurableObject(storeOf(env, user.id), (_store, state): Pinned => {
      const tables = moveOrder().map((name) => {
        const cursor = state.storage.sql.exec(
          `SELECT rowid, * FROM ${name} WHERE user_id = ? ORDER BY rowid`,
          user.id,
        );
        const columns = cursor.columnNames.slice(1);
        const rows = [...cursor.raw()].map((row) =>
          row.map((value): Value => (value instanceof ArrayBuffer ? { hex: hex(value) } : value)),
        );
        return { name, columns, rows };
      });
      const migration = STORE_MIGRATIONS.at(-1)?.name ?? "";
      // Only what the test asks for: the seed's other names look like secrets to the secret scan.
      const { item, page } = library;
      const filled = tables.filter((t) => t.rows.length);
      return { migration, member: user.id, library: { item, page }, tables: filled };
    });
    // As hexadecimal: what the log cleans out of a line (`cleanLogs`) is what this has to carry.
    const text = JSON.stringify(pinned).replaceAll(user.id, MEMBER);
    console.log(`PINNED ${hex(new TextEncoder().encode(text).buffer as ArrayBuffer)}`);
  });

  it("applies every migration since, and every row still points to something", async () => {
    const user = await holder("Filled, then migrated");
    // A whole library: nearly every table of it has a row.
    expect(user.pinned.tables.length).toBeGreaterThan(25);
    const since = STORE_MIGRATIONS.filter((m) => m.name > user.pinned.migration);
    await runInDurableObject(storeOf(env, user.id), (_store, state) => {
      expect(upToDate(state.storage).applied).toEqual(since.map((m) => m.name));
      const { sql } = state.storage;
      expect(sql.exec("PRAGMA foreign_key_check").toArray()).toEqual([]);
      expect(sql.exec("PRAGMA quick_check").toArray()).toEqual([{ quick_check: "ok" }]);
    });
    // And the library is read, through the door.
    const { item, page } = user.pinned.library;
    for (const path of ["/shelves", "/items", `/items/${item}`, `/pages/${page}`, "/chat"]) {
      const answer = await call(path, { cookie: user.cookie });
      expect(answer.status, path).toBe(200);
      if (path !== "/shelves") expect(await answer.text(), path).toContain(CANARY);
    }
    await settleBackground();
  });

  /** One an empty store takes and a filled one does not: it loses the rows others point to. */
  const LOSES = {
    name: "9999_loses_rows.sql",
    sql: "PRAGMA defer_foreign_keys = ON;\nDELETE FROM items;",
  };

  it("is refused whole when the rows do not fit it, which an empty store would not show", async () => {
    const user = await holder("Filled, then refused");
    await runInDurableObject(storeOf(env, user.id), (_store, state) => {
      upToDate(state.storage);
      const items = () => state.storage.sql.exec("SELECT COUNT(*) AS n FROM items").one().n;
      const before = items();
      expect(before).toBeGreaterThan(0);
      let refused: unknown;
      try {
        upToDate(state.storage, [...STORE_MIGRATIONS, LOSES]);
      } catch (error) {
        refused = error;
      }
      expect(refused).toBeInstanceOf(StoreBehind);
      expect((refused as StoreBehind).migration).toBe(LOSES.name);
      expect(items()).toBe(before);
    });
    const empty = env.MEMBER_STORE.getByName(`empty-${user.id}`);
    await runInDurableObject(empty, async (_store, state) => {
      expect(upToDate(state.storage, [...STORE_MIGRATIONS, LOSES]).applied).toContain(LOSES.name);
      await state.storage.deleteAll();
    });
  });

  it("that a store refuses is answered in the app's words, named in the log and tried again", async () => {
    const user = await holder("Behind");
    const written = vi.spyOn(console, "error").mockImplementation(() => {});
    const events = () =>
      written.mock.calls
        .map(([first]) => first as Record<string, string>)
        .filter((first) => first?.["event.name"] === "store.failed");
    useStoreMigrations([...STORE_MIGRATIONS, LOSES]);
    await asleep(user.id);
    const answer = await call("/items", { cookie: user.cookie });
    expect(answer.status).toBe(503);
    expect(await answer.json()).toEqual({ error: STORE_BEHIND });
    expect(events()).toEqual([
      {
        message: "A store's own work failed (schema)",
        "event.name": "store.failed",
        part: "schema",
        migration: LOSES.name,
      },
    ]);
    // Code outside the store is told so too, in words that count as a fault of ours.
    await expect(
      libraryOf(env, user.id, "own").prepare("SELECT 1 FROM items").first(),
    ).rejects.toThrow(/^D1_ERROR/);
    // Its alarm never ends: a look that failed for a day goes on once a day.
    const waits: number[] = [];
    for (let look = 0; look < 9; look++) {
      const at = Date.now();
      await runInDurableObject(storeOf(env, user.id), (_s, state) => state.storage.setAlarm(at));
      expect(await runDurableObjectAlarm(storeOf(env, user.id))).toBe(true);
      const next = await runInDurableObject(storeOf(env, user.id), (_s, state) =>
        state.storage.getAlarm(),
      );
      waits.push(Math.round(((next ?? 0) - at) / 3600_000));
    }
    expect(waits.every((hours) => hours <= 24)).toBe(true);
    expect(Math.max(...waits)).toBe(24);
    // The release that mends it opens the library again.
    useStoreMigrations();
    expect((await call("/items", { cookie: user.cookie })).status).toBe(200);
    await settleBackground();
  });
});
