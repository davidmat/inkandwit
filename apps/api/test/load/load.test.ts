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
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createUser } from "../helpers";
import { seed } from "../isolation-seed";
import { fill } from "./fill";
import { type Cost, measureReads, measureSteps, NO_FILE, report } from "./measure";

/** `LOAD=<members>x<items>`, from the vitest config; empty in CI. */
const LOAD = /^(\d+)x(\d+)$/.exec(String((env as unknown as { LOAD?: string }).LOAD ?? ""));

/**
 * Reads whose rows grow with other members' libraries, each with the issue that will fix it. A
 * read that is not here must not grow.
 */
const GROWS: Record<string, string> = {
  // One search index holds everyone's text: a keyword search reads every member's matches and
  // then keeps the asker's.
  "GET /search": "https://github.com/davidmat/inkandwit/issues/447",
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
    const steps = await measureSteps();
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
      ].join("\n"),
    );
    expect(reads.length).toBeGreaterThan(40);
  }, 3_600_000);
});
