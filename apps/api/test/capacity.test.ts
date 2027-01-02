/**
 * Capacity (docs/scaling.md, decision 991): the `statistics` step measures how far the app is
 * from its platform's limits, as numbers for everyone together.
 *
 * The test files share one database, so each test measures days of a year of its own.
 */
import { env } from "cloudflare:test";
import { monthStart } from "@library/ai";
import { CAPACITY_TABLES, STAT_CAPACITY, tableFigures } from "@library/schema";
import { describe, expect, it } from "vitest";
import { measureCapacity } from "../src/capacity";
import { runJob } from "../src/jobs";
import { rollUp, statistics } from "../src/statistics";
import { newId } from "../src/util";
import { createUser, queued, testEnv, vectors, withPortalSetting } from "./helpers";

const DAY = 86_400_000;
const CANARY = "wombatweight";

async function figuresOn(at: number): Promise<Record<string, number>> {
  const answer = await statistics(env.DB, 1, at);
  return Object.fromEntries(
    Object.entries(answer.figures).map(([name, values]) => [name, values[0] ?? 0]),
  );
}

async function contentOf(userId: string, blocks: string): Promise<void> {
  const item = newId();
  const at = Date.now();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO items (id, user_id, url, title, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'ready', ?, ?)",
    ).bind(item, userId, `https://${CANARY}.example/${item}`, CANARY, at, at),
    env.DB.prepare(
      "INSERT INTO contents (id, user_id, item_id, blocks, extractor_name, extractor_version, quality, created_at, updated_at) VALUES (?, ?, ?, ?, 'test', '1', 1, ?, ?)",
    ).bind(newId(), userId, item, blocks, at, at),
  ]);
}

describe("capacity", () => {
  it("measures the database, the vectors, the queue and the tables that grow", async () => {
    const at = Date.UTC(2071, 2, 3, 10);
    const user = await createUser("Capacity Measured");
    // Two bytes a letter, so that bytes are counted and not characters.
    await contentOf(user.id, "é".repeat(5000));
    const before = await measureCapacity(testEnv, at);
    expect(before.measured).toBeGreaterThan(0);
    const first = await figuresOn(at);

    expect(first[STAT_CAPACITY.database]).toBeGreaterThan(100_000);
    expect(first[STAT_CAPACITY.feeds]).toBe(40_960);
    expect(first[STAT_CAPACITY.vectors] ?? 0).toBe(vectors.vectors.size);
    expect(first[STAT_CAPACITY.backlog] ?? 0).toBe(queued.length);
    for (const table of CAPACITY_TABLES) {
      const names = tableFigures(table);
      // A table nothing is in has no figure: zero is not written twice a day for nothing.
      expect(first[names.bytes] ?? 0, table).toBeGreaterThanOrEqual(0);
      if (first[names.rows]) expect(first[names.bytes], table).toBeGreaterThan(0);
    }
    expect(first[tableFigures("contents").rows], "rows of contents").toBeGreaterThan(0);

    // The search index is weighed whole: a row is its text and the four columns kept beside
    // it, so a row of no text still weighs what its ids do.
    const search = tableFigures("search");
    const id = "s".repeat(200);
    await env.DB.prepare(
      "INSERT INTO search_index (title, body, user_id, kind, target_id, item_id) VALUES ('', '', ?, 'note', ?, ?)",
    )
      .bind(user.id, id, id)
      .run();
    await measureCapacity(testEnv, at, true);
    const withRow = await figuresOn(at);
    expect(
      (withRow[search.rows] ?? 0) - (first[search.rows] ?? 0),
      "rows of the search index",
    ).toBeGreaterThanOrEqual(1);
    expect(
      (withRow[search.bytes] ?? 0) - (first[search.bytes] ?? 0),
      "bytes of the search index",
    ).toBeGreaterThanOrEqual(400);
    await env.DB.prepare("DELETE FROM search_index WHERE target_id = ? AND user_id = ?")
      .bind(id, user.id)
      .run();

    // The tables are weighed once a day; "Run now" weighs them again.
    await contentOf(user.id, "é".repeat(5000));
    await measureCapacity(testEnv, at + 15 * 60_000);
    expect((await figuresOn(at))[tableFigures("contents").bytes]).toBe(
      first[tableFigures("contents").bytes],
    );
    await measureCapacity(testEnv, at + 30 * 60_000, true);
    const again = await figuresOn(at);
    expect(
      (again[tableFigures("contents").bytes] ?? 0) - (first[tableFigures("contents").bytes] ?? 0),
    ).toBeGreaterThanOrEqual(10_000);
    expect(again[tableFigures("contents").rows]).toBe(
      (first[tableFigures("contents").rows] ?? 0) + 1,
    );
  });

  it("keeps the most the queue held in a day, and what it holds now", async () => {
    const at = Date.UTC(2071, 2, 5, 10);
    const holds = (backlogCount: number) => ({ metrics: async () => ({ backlogCount }) });
    const queue = (backlogCount: number) =>
      ({ ...testEnv, INGEST: holds(backlogCount - 2), SLOW: holds(2) }) as unknown as Env;
    await measureCapacity(queue(40), at);
    await measureCapacity(queue(7), at + 15 * 60_000);
    const figures = await figuresOn(at);
    expect(figures[STAT_CAPACITY.backlog]).toBe(7);
    expect(figures[STAT_CAPACITY.backlogPeak]).toBe(40);
  });

  it("leaves out what could not be measured, and still measures the rest", async () => {
    const at = Date.UTC(2071, 2, 7, 10);
    const broken = {
      ...testEnv,
      VECTORS: {
        describe: async () => {
          throw new Error("the index is away");
        },
      },
      INGEST: {},
    } as unknown as Env;
    await measureCapacity(broken, at);
    const figures = await figuresOn(at);
    expect(figures[STAT_CAPACITY.vectors]).toBeUndefined();
    expect(figures[STAT_CAPACITY.backlog]).toBeUndefined();
    expect(figures[STAT_CAPACITY.database]).toBeGreaterThan(0);
  });

  it("weighs again only the table that could not be weighed", async () => {
    const at = Date.UTC(2071, 2, 9, 10);
    // A database that notes which statements weigh a table, and refuses one of them at first.
    const weighings: string[] = [];
    let refuse = true;
    const noting = new Proxy(env.DB, {
      get(db, key) {
        if (key !== "prepare") return Reflect.get(db, key).bind?.(db) ?? Reflect.get(db, key);
        return (sql: string) => {
          if (/SUM\(/.test(sql) && /COUNT\(\*\)/.test(sql)) {
            weighings.push(sql);
            if (refuse && sql.includes("JOIN pages x")) throw new Error("too long");
          }
          return db.prepare(sql);
        };
      },
    });
    const withDb = { ...testEnv, DB: noting } as unknown as Env;
    await measureCapacity(withDb, at);
    expect(weighings).toHaveLength(CAPACITY_TABLES.length);
    let figures = await figuresOn(at);
    expect(figures[tableFigures("pages").rows]).toBeUndefined();
    expect(figures[tableFigures("pages").weighed]).toBeUndefined();
    expect(figures[tableFigures("contents").rows]).toBeGreaterThanOrEqual(0);
    expect(figures[tableFigures("contents").weighed]).toBe(1);

    // Not at every run: a weighing reads the whole table, so it waits for the next hour.
    weighings.length = 0;
    await measureCapacity(withDb, at + 15 * 60_000);
    expect(weighings).toHaveLength(0);

    // The hour's first run weighs the one that is missing, and no other.
    weighings.length = 0;
    refuse = false;
    await measureCapacity(withDb, at + 60 * 60_000);
    expect(weighings).toHaveLength(1);
    expect(weighings[0]).toContain("JOIN pages x");
    figures = await figuresOn(at);
    expect(figures[tableFigures("pages").rows]).toBeGreaterThanOrEqual(0);
    expect(figures[tableFigures("pages").weighed]).toBe(1);

    // And once every table has its weight, a run weighs none, unless it is "Run now".
    weighings.length = 0;
    await measureCapacity(withDb, at + 120 * 60_000);
    expect(weighings).toHaveLength(0);
    await measureCapacity(withDb, at + 45 * 60_000, true);
    expect(weighings).toHaveLength(CAPACITY_TABLES.length);
  });

  it("weighs the tables once a week once the database is large", async () => {
    const at = Date.UTC(2071, 5, 2, 10);
    const weighedOn = async (when: number) =>
      (await figuresOn(when))[tableFigures("contents").weighed] === 1;
    // Every database is "large" for this test: the last argument is the size it begins at.
    await measureCapacity(testEnv, at, false, 0);
    expect(await weighedOn(at)).toBe(true);
    // Six days on its weight still stands, so the table is not read again.
    await measureCapacity(testEnv, at + 6 * DAY, false, 0);
    expect(await weighedOn(at + 6 * DAY)).toBe(false);
    // A week on it is weighed again.
    await measureCapacity(testEnv, at + 7 * DAY, false, 0);
    expect(await weighedOn(at + 7 * DAY)).toBe(true);
    // A small database is weighed every day, whatever was weighed the day before.
    await measureCapacity(testEnv, at + 8 * DAY);
    expect(await weighedOn(at + 8 * DAY)).toBe(true);
  });

  it("says a table was weighed when nothing is in it", async () => {
    const at = Date.UTC(2071, 2, 13, 10);
    // The test files share one database, so no table can be emptied for this: the statement
    // that weighs one table is answered as an empty table answers it.
    const emptied = new Proxy(env.DB, {
      get(db, key) {
        if (key !== "prepare") return Reflect.get(db, key).bind?.(db) ?? Reflect.get(db, key);
        return (sql: string) =>
          sql.includes("JOIN events x") ? db.prepare("SELECT 0 AS n, 0 AS bytes") : db.prepare(sql);
      },
    });
    await measureCapacity({ ...testEnv, DB: emptied } as unknown as Env, at);
    const figures = await figuresOn(at);
    const names = tableFigures("events");
    // Nothing in it is written as nothing, and the day is marked: an answer has a number for
    // every day, so without the mark this day would read like one that was never weighed.
    expect(figures[names.rows]).toBe(0);
    expect(figures[names.bytes]).toBe(0);
    expect(figures[names.weighed]).toBe(1);
  });

  it("never fails the step, even when the database refuses its writes", async () => {
    const at = Date.UTC(2071, 2, 11, 10);
    const refusing = new Proxy(env.DB, {
      get(db, key) {
        if (key === "batch")
          return async () => {
            throw new Error("the database is away");
          };
        return Reflect.get(db, key).bind?.(db) ?? Reflect.get(db, key);
      },
    });
    const withDb = { ...testEnv, DB: refusing } as unknown as Env;
    await expect(measureCapacity(withDb, at)).resolves.toEqual({ measured: 0 });
    expect((await figuresOn(at))[STAT_CAPACITY.vectors]).toBeUndefined();
  });

  it("is kept when the day is counted again, and when it is closed", async () => {
    const at = Date.UTC(2071, 2, 9, 10);
    await measureCapacity(testEnv, at);
    const measured = (await figuresOn(at))[STAT_CAPACITY.database];
    await rollUp(env.DB, at + 2 * 3_600_000, true);
    expect((await figuresOn(at))[STAT_CAPACITY.database]).toBe(measured);
    await rollUp(env.DB, at + DAY, true);
    const answer = await statistics(env.DB, 2, at + DAY);
    expect(answer.closed[0]).toBe(true);
    expect(answer.figures[STAT_CAPACITY.database]?.[0]).toBe(measured);
  });

  it("is part of the statistics step, with the month's spend and its ceiling", async () => {
    const at = Date.UTC(2071, 3, 2, 10);
    const result = await runJob(testEnv, "statistics", true);
    expect(result).toMatchObject({ days: expect.any(Number), measured: expect.any(Number) });
    expect((await figuresOn(Date.now()))[STAT_CAPACITY.database]).toBeGreaterThan(0);
    await measureCapacity(testEnv, at);
    await env.DB.prepare("INSERT INTO spend_months (month, micro_eur) VALUES (?, ?)")
      .bind(monthStart(at), 12_500_000)
      .run();
    await withPortalSetting("spend_ceiling_eur", "40", async () => {
      const answer = await statistics(env.DB, 7, at);
      expect(answer.month).toEqual({ spentMicroEur: 12_500_000, ceilingMicroEur: 40_000_000 });
      expect(answer.figures[STAT_CAPACITY.database]?.at(-1)).toBeGreaterThan(0);
    });
  });

  it("answers numbers only: no word of a library is in a figure or its name", async () => {
    const at = Date.UTC(2071, 3, 4, 10);
    await measureCapacity(testEnv, at, true);
    expect(JSON.stringify(await statistics(env.DB, 1, at))).not.toContain(CANARY);
  });
});
