/**
 * The load rig (issue #438, docs/scaling.md): a member's read must cost the same however many
 * other members there are. The test fills one member's library, measures every read of the
 * contract as that member, adds other members with libraries of their own, and measures again:
 * a read whose rows grew read somebody else's data to answer, which is what stops scaling first
 * (and is one step from a leak). The reads known to grow are listed with their issue, and the
 * test also fails when a listed one has stopped growing, so the list stays true.
 *
 * With `LOAD` set (`LOAD=10x10000 pnpm --filter @library/api load`), the same rig fills that many
 * members with that many items each and prints what every read and every step of the schedule
 * costs, for the report in docs/scaling.md. That run takes minutes and is no part of CI.
 */
import { applyD1Migrations, env } from "cloudflare:test";
import { STAT_DAYS_MAX } from "@library/schema";
import { describe, expect, it } from "vitest";
import { runJob } from "../../src/jobs";
import { rollUp } from "../../src/statistics";
import { call, createUser, testEnv } from "../helpers";
import { seed } from "../isolation-seed";
import { moveToStore } from "../store-copy";
import { counting } from "./counting";
import { fill } from "./fill";
import {
  type Cost,
  measureReads,
  measureSteps,
  measureStoreReads,
  NO_FILE,
  report,
} from "./measure";

/** `LOAD=<members>x<items>`, from the vitest config; empty in CI. */
const LOAD = /^(\d+)x(\d+)$/.exec(env.LOAD ?? "");

/**
 * Reads whose rows grow with other members' libraries, each with the issue that will fix it. A
 * read that is not here must not grow.
 */
const GROWS: Record<string, string> = {
  // One search index holds everyone's text: a keyword search reads every member's matches and
  // then keeps the asker's.
  "GET /search": "https://github.com/davidmat/inkandwit/issues/556",
};

/** A member whose library has one of everything, and `items` items in bulk beside it. */
async function measured(items: number) {
  const user = await createUser("Load Measured");
  const library = await seed(user);
  await fill(env.DB, user.id, `m${user.id.slice(0, 8)}`, items);
  return { user, library };
}

/** Another member, away for a month so that no run of the Librarian starts for them. */
async function another(index: number, items: number): Promise<void> {
  const user = await createUser(`Load Other ${index}`);
  await env.DB.prepare("UPDATE users SET seen_at = ? WHERE id = ?")
    .bind(Date.now() - 30 * 86_400_000, user.id)
    .run();
  await fill(env.DB, user.id, `o${user.id.slice(0, 8)}`, items);
}

describe.skipIf(LOAD)("a member's reads", () => {
  it("cost the same however many other members there are", async () => {
    const ITEMS = 150;
    const { user, library } = await measured(ITEMS);
    // Twice: the first call fills what the Worker keeps in memory (settings, the session).
    await measureReads(user, library);
    const alone = await measureReads(user, library);
    for (let index = 0; index < 4; index++) await another(index, ITEMS);
    const among = await measureReads(user, library);

    // The rig measures something: the reads answer, and the database says what they read.
    const failed = among.filter(
      (cost) => Number(cost.status) >= 400 && !(cost.status === 404 && NO_FILE.has(cost.name)),
    );
    expect(failed.map((cost) => `${cost.name}: ${cost.status}`)).toEqual([]);
    expect(among.reduce((sum, cost) => sum + cost.rowsRead, 0)).toBeGreaterThan(ITEMS);

    const before = new Map(alone.map((cost) => [cost.name, cost]));
    const grew: string[] = [];
    const settled: string[] = [];
    for (const cost of among) {
      const was = (before.get(cost.name) as Cost).rowsRead;
      // A handful of rows is noise (a setting read again); a library's worth is not.
      const grows = cost.rowsRead > was + 20;
      if (grows && !GROWS[cost.name])
        grew.push(`${cost.name}: ${was} rows alone, ${cost.rowsRead} among five members`);
      if (!grows && GROWS[cost.name]) settled.push(`${cost.name}: take it off GROWS`);
    }
    expect(
      grew,
      "these reads read other members' rows: fix them, or list them with an issue",
    ).toEqual([]);
    expect(settled).toEqual([]);
  }, 120_000);
});

describe.skipIf(LOAD)("a search in Feeds (decision 1688)", () => {
  it("reads the member's own entries, a few rows each, and nobody else's", async () => {
    const ENTRIES = 150;
    const { user } = await measured(ENTRIES);
    const find = async () => {
      const counted = counting(env.DB);
      const response = await call(
        "/entries?q=found+nowhere",
        { cookie: user.cookie },
        { ...testEnv, DB: counted.db },
      );
      expect(((await response.json()) as { entries: unknown[] }).entries).toEqual([]);
      return counted.take().rowsRead;
    };
    await find();
    const alone = await find();
    const kept = await env.DB.prepare("SELECT COUNT(*) AS n FROM entries WHERE user_id = ?")
      .bind(user.id)
      .first<number>("n");
    // Each entry, its source, and the handful of rows a session is.
    expect(alone).toBeGreaterThan(100);
    expect(alone).toBeLessThan(3 * (kept ?? 0) + 50);
    for (let index = 5; index < 7; index++) await another(index, ENTRIES);
    expect(await find()).toBeLessThan(alone + 20);
  }, 120_000);
});

/**
 * Reads that cost more as the member's own library grows, each with why. A read that is not here
 * must cost the same in a library four times the size (issue #505).
 */
const OWN_GROWS: Record<string, string> = {
  "GET /shelves": "a count: one row of an index for each item, which the test holds it to",
  "GET /up-next": "it ranks the Reading shelf, which is a quarter of the rig's library",
  "GET /encyclopedia": "it counts every topic's items and a month of revisions (#505)",
  "GET /search": "one index holds everyone's text (#556), and it sums the month's ledger (#440)",
  "GET /sources": "a count: the unread entries of each source",
  "GET /sources/export": "a count: the unread entries of each source",
  "GET /membership": "it sums the month's ledger rows (#440)",
  "GET /membership/export": "it lists every item, to cut the archive into parts",
  "GET /membership/card": "it counts the items, highlights and pages (#505)",
};

/**
 * Steps that read more as the libraries grow, each with its issue. A step that is not here must
 * read the same with ten times the items (issues #504 and #506).
 */
const STEP_GROWS: Record<string, string> = {
  // It reads every source to find the ones that are due, and the rig's libraries grow in sources too.
  "step periodicals": "https://github.com/davidmat/inkandwit/issues/442",
};
/**
 * Not compared: what the statistics step reads depends on the clock (a day is counted once an
 * hour, the tables are weighed once a day), so two runs a moment apart say nothing. Its cost is
 * issue #503's.
 */
const BY_THE_CLOCK = new Set(["step statistics"]);

/** The lines for what grew and for what is listed as growing and did not. */
function compare(before: Cost[], after: Cost[], listed: Record<string, string>) {
  const was = new Map(before.map((cost) => [cost.name, cost.rowsRead]));
  const grew: string[] = [];
  const settled: string[] = [];
  for (const cost of after) {
    if (BY_THE_CLOCK.has(cost.name)) continue;
    const rows = was.get(cost.name) as number;
    // A handful of rows is noise; a library's worth is not.
    const grows = cost.rowsRead > rows + 20;
    if (grows && !listed[cost.name]) grew.push(`${cost.name}: ${rows} rows, then ${cost.rowsRead}`);
    if (!grows && listed[cost.name]) settled.push(`${cost.name}: take it off the list`);
  }
  return { grew, settled };
}

describe.skipIf(LOAD)("growth with the library", () => {
  it("a read costs the same however large the member's own library is", async () => {
    // Large enough to begin with that every list has a full page to show.
    const SMALL = 400;
    const MORE = 1200;
    const { user, library } = await measured(SMALL);
    await measureReads(user, library);
    const small = await measureReads(user, library);
    await fill(env.DB, user.id, `n${user.id.slice(0, 8)}`, MORE);
    // What each statement of a read cost, for the message when one thing reads too much.
    const statements = new Map<string, string[]>();
    const large = await measureReads(user, library, (read, sql, rowsRead) => {
      if (rowsRead > 3)
        statements.set(read, [
          ...(statements.get(read) ?? []),
          `${rowsRead}: ${sql.replace(/\s+/g, " ").slice(0, 160)}`,
        ]);
    });

    const { grew, settled } = compare(small, large, OWN_GROWS);
    expect(
      grew,
      "these reads read the member's whole library: fix them, or list them with the reason",
    ).toEqual([]);
    expect(settled).toEqual([]);
    // The counts are an index scan and no more: a row for each item, not two.
    const shelves = large.find((cost) => cost.name === "GET /shelves") as Cost;
    expect(shelves.rowsRead).toBeLessThan(SMALL + MORE + 50);
    // One thing is a handful of rows (the two the issue names first).
    for (const name of ["GET /items/{id}/enrichment", "GET /pages/{id}"])
      expect(
        (large.find((cost) => cost.name === name) as Cost).rowsRead,
        `${name}:\n${(statements.get(name) ?? []).join("\n")}`,
      ).toBeLessThan(60);
  }, 240_000);

  it("a read from a member's store costs what it cost from the database, and no more as the library grows", async () => {
    const SMALL = 400;
    const MORE = 1200;
    // Two members, since a store is filled by copying a library into it: one with a small
    // library and one with a large one, each with one of everything.
    const small = await measured(SMALL);
    const large = await measured(SMALL + MORE);
    await measureReads(small.user, small.library);
    const inDatabase = await measureReads(small.user, small.library);
    await moveToStore(small.user.id);
    await moveToStore(large.user.id);
    await measureStoreReads(small.user, small.library);
    const inStore = await measureStoreReads(small.user, small.library);
    const statements = new Map<string, string[]>();
    await measureStoreReads(large.user, large.library);
    const grown = await measureStoreReads(large.user, large.library, (read, sql, rowsRead) => {
      if (rowsRead > 3)
        statements.set(read, [
          ...(statements.get(read) ?? []),
          `${rowsRead}: ${sql.replace(/\s+/g, " ").slice(0, 160)}`,
        ]);
    });
    // In its store a read is answered as it was, by no more rows than the database read for
    // it: what it asks of the register (the ledger, the account's line) is counted with it.
    const whole = (costs: Awaited<ReturnType<typeof measureStoreReads>>): Cost[] =>
      costs.map((cost) => ({ ...cost, rowsRead: cost.rowsRead + cost.beside }));
    const before = new Map(inDatabase.map((cost) => [cost.name, cost]));
    const dearer: string[] = [];
    for (const cost of whole(inStore)) {
      const was = before.get(cost.name) as Cost;
      if (cost.status !== was.status)
        dearer.push(`${cost.name}: answered ${cost.status}, the database ${was.status}`);
      if (cost.rowsRead > was.rowsRead + 5)
        dearer.push(`${cost.name}: ${cost.rowsRead} rows, the database ${was.rowsRead}`);
    }
    expect(dearer).toEqual([]);
    expect(inStore.length).toBeGreaterThan(40);
    // And it grows with the library only where the same read does in the database.
    const { grew, settled } = compare(whole(inStore), whole(grown), OWN_GROWS);
    expect(
      grew.map(
        (line) => `${line}\n${(statements.get(line.split(":")[0] as string) ?? []).join("\n")}`,
      ),
      "these reads read the member's whole library in its store",
    ).toEqual([]);
    expect(settled).toEqual([]);
    // A search reads one member's index there, where the database's holds everyone's (#556).
    const search = inStore.find((cost) => cost.name === "GET /search") as Cost;
    expect(search.rowsRead).toBeLessThan((before.get("GET /search") as Cost).rowsRead);
  }, 600_000);

  it("a step of the schedule with nothing due reads the same however large the libraries are", async () => {
    // A database of the rig's own: the steps work on every account there is, and the test
    // files share theirs.
    const db = env.LOAD_DB;
    await applyD1Migrations(db, env.TEST_MIGRATIONS);
    const at = Date.now();
    const members = ["load-a", "load-b", "load-c"];
    for (const id of members) {
      await db.batch([
        db
          .prepare(
            "INSERT INTO invites (id, token_hash, created_at, expires_at, used_at, used_by) VALUES (?, ?, ?, ?, ?, ?)",
          )
          .bind(`invite-${id}`, `hash-${id}`, at, at + 1, at, id),
        // Looked after a moment ago, and away for a month: nothing is due for anyone.
        db
          .prepare(
            `INSERT INTO users (id, name, invite_id, created_at, updated_at, seen_at,
               librarian_review_at, publicist_pitch_at, encyclopedia_upkeep_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(id, id, `invite-${id}`, at, at, at - 30 * 86_400_000, at, at, at),
      ]);
      await fill(db, id, `s${id}`, 100);
    }
    // Twice: the first tick does what waited (it counts a month of days).
    await measureSteps(db);
    const small = await measureSteps(db);
    for (const id of members) await fill(db, id, `t${id}`, 900);
    const large = await measureSteps(db);

    expect(large.filter((cost) => cost.status !== "ok").map((cost) => cost.name)).toEqual([]);
    const { grew, settled } = compare(small, large, STEP_GROWS);
    expect(
      grew,
      "these steps read the libraries to find nothing to do: fix them, or list them with an issue",
    ).toEqual([]);
    expect(settled).toEqual([]);
    // The step that read every pipeline job (#504), and the two that read every entry and every
    // line of the activity log (#506).
    for (const name of ["step stalled", "step librarian", "step bulletin"])
      expect((large.find((cost) => cost.name === name) as Cost).rowsRead, name).toBeLessThan(100);
  }, 240_000);
  it("deletes what is due without reading the libraries", async () => {
    const db = env.LOAD_DB;
    await applyD1Migrations(db, env.TEST_MIGRATIONS);
    const at = Date.now();
    const id = "load-due";
    await db.batch([
      db
        .prepare(
          "INSERT INTO invites (id, token_hash, created_at, expires_at, used_at, used_by) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(`invite-${id}`, `hash-${id}`, at, at + 1, at, id),
      db
        .prepare(
          "INSERT INTO users (id, name, invite_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        )
        .bind(id, id, `invite-${id}`, at, at),
    ]);
    /** What went to Deleted long ago: a highlight, a Collection, a pitch and a topic. */
    const due = async (key: string) => {
      const gone = at - 400 * 86_400_000;
      await db.batch([
        db.prepare("UPDATE highlights SET deleted_at = ? WHERE id = ?").bind(gone, `${key}-h1`),
        db
          .prepare(
            "INSERT INTO collections (id, user_id, name, used_at, created_at, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
          )
          .bind(`${key}-c`, id, key, gone, gone, gone, gone),
        db
          .prepare(
            "INSERT INTO topics (id, user_id, name, created_at, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?)",
          )
          .bind(`${key}-t`, id, key, gone, gone, gone),
      ]);
    };
    const statements: string[] = [];
    const counted = counting(db, (sql, rows) => {
      if (rows > 20) statements.push(`${rows}: ${sql.replace(/\s+/g, " ").slice(0, 200)}`);
    });
    const run = async () => {
      counted.take();
      statements.length = 0;
      const done = await runJob({ ...testEnv, DB: counted.db }, "retention", false);
      return { done, rows: counted.take().rowsRead };
    };
    await fill(db, id, "due1", 100);
    await run();
    await due("due1");
    const small = await run();
    await fill(db, id, "due2", 1000);
    await due("due2");
    const large = await run();
    const left = await db
      .prepare(
        "SELECT (SELECT COUNT(*) FROM highlights WHERE deleted_at IS NOT NULL) + (SELECT COUNT(*) FROM collections) AS n",
      )
      .first("n");
    expect(left).toBe(0);
    expect(large.rows, statements.join("\n")).toBeLessThan(small.rows + 40);
  }, 120_000);

  it("the statistics count a day from that day's rows, and what there is from a row each", async () => {
    const db = env.LOAD_DB;
    await applyD1Migrations(db, env.TEST_MIGRATIONS);
    const at = Date.now();
    const members = ["load-d", "load-e", "load-f"];
    for (const id of members) {
      await db.batch([
        db
          .prepare(
            "INSERT INTO invites (id, token_hash, created_at, expires_at, used_at, used_by) VALUES (?, ?, ?, ?, ?, ?)",
          )
          .bind(`invite-${id}`, `hash-${id}`, at, at + 1, at, id),
        db
          .prepare(
            "INSERT INTO users (id, name, invite_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
          )
          .bind(id, id, `invite-${id}`, at, at),
      ]);
      await fill(db, id, `u${id}`, 200);
    }
    // Every day but today is closed, so the step counts the open day alone, as it does in an
    // app that has been running.
    await db
      .prepare(
        `WITH RECURSIVE d(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM d WHERE n < ?2)
         INSERT OR REPLACE INTO stat_rolls (day, rolled_at, closed)
         SELECT ?1 - n * 86400000, ?3, 1 FROM d`,
      )
      .bind(Math.floor(at / 86_400_000) * 86_400_000, STAT_DAYS_MAX, at)
      .run();
    const counted = counting(db);
    const before = await rollUp(counted.db, at, true);
    const small = counted.take().rowsRead;
    // Libraries ten times the size, all of it older than today.
    const MORE = 2000;
    for (const id of members) await fill(db, id, `v${id}`, MORE, at - 40 * 86_400_000);
    const after = await rollUp(counted.db, at, true);
    const large = counted.take().rowsRead;

    expect(before.days).toBe(1);
    expect(after.days).toBe(1);
    // Nothing was made today, so the day's count grows only by what there is to count at its
    // end: a row for each item and each page (a page for every tenth item). It was about ten rows
    // an item while every table was read whole (issue #503).
    const grew = (large - small) / (members.length * MORE);
    expect(grew).toBeGreaterThan(1);
    expect(grew).toBeLessThan(1.5);
  }, 240_000);
});

describe.skipIf(!LOAD)("the load report", () => {
  it("fills the libraries and prints what every read and step costs", async () => {
    const members = Number(LOAD?.[1]);
    const items = Number(LOAD?.[2]);
    const started = performance.now();
    const { user, library } = await measured(items);
    for (let index = 1; index < members; index++) await another(index, items);
    const filled = performance.now() - started;
    const { meta } = await env.DB.prepare("SELECT 1").run();
    await measureReads(user, library);
    const reads = await measureReads(user, library);
    // Nothing is due: every account was looked after a moment ago and nobody is here, so a
    // step's cost is what it reads to find that out, which every tick pays.
    const now = Date.now();
    await env.DB.prepare(
      "UPDATE users SET librarian_review_at = ?1, publicist_pitch_at = ?1, encyclopedia_upkeep_at = ?1, seen_at = ?2",
    )
      .bind(now, now - 30 * 86_400_000)
      .run();
    const first = await measureSteps();
    // The statement of each step that read the most: where to look when a step reads much.
    const most = new Map<string, { rows: number; sql: string }>();
    const steps = await measureSteps(undefined, (step, sql, rowsRead) => {
      if (rowsRead > (most.get(step)?.rows ?? 100))
        most.set(step, { rows: rowsRead, sql: sql.replace(/\s+/g, " ").slice(0, 300) });
    });
    console.log(
      [
        `### ${members} members of ${items} items`,
        "",
        `Filled in ${Math.round(filled / 1000)} s; the database is ${(meta.size_after / 1e6).toFixed(0)} MB.`,
        "",
        report("Reads, as one member", reads),
        "",
        report(
          "Steps of the schedule, the first tick (the statistics count a month of days)",
          first,
        ),
        "",
        report("Steps of the schedule, a tick with nothing due", steps),
        "",
        "#### The statement that read the most, for each step that read over a hundred rows in one",
        "",
        ...[...most].map(([step, { rows, sql }]) => `- \`${step}\`, ${rows} rows: \`${sql}\``),
      ].join("\n"),
    );
    expect(reads.length).toBeGreaterThan(40);
  }, 3_600_000);
});
