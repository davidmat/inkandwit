/**
 * A change, and each stage of the work after it, must cost the same however large the library is
 * (#831): the other half of the load rig (`load.test.ts` holds the reads and the schedule).
 */
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { PipelineMessage } from "../../src/pipeline";
import { IN_STORE } from "../../src/store/door";
import { MESSAGES } from "../messages";
import { changesOf, type Each, measureChange, measureStage } from "./changes";
import { type Cost, report } from "./measure";

/**
 * Statements that may read more as the library grows, each by words of its own, with why.
 */
const GROWS: [words: string, why: string][] = [
  [
    "SELECT id, url, status FROM items WHERE user_id = ? AND site IN (",
    "every item of the page's site is compared on each save (#349)",
  ],
  [
    "COALESCE(SUM(input_units), 0) AS saved FROM usage",
    "a day's saves are counted in the ledger (#440)",
  ],
  [
    "COALESCE(SUM(cost_micro_eur), 0) FROM usage",
    "the month is summed in the ledger for each model call (#440)",
  ],
  [
    "FROM usage WHERE user_id = ? AND workload = 'recipe'",
    "a day's recipes are counted in the ledger (#440)",
  ],
  [
    "DELETE FROM events WHERE user_id = ?1 AND ((target_type",
    "once for an item deleted for good; an index of every event would cost each open and save",
  ],
  [
    "FROM entries WHERE user_id = ? AND source_id = ?",
    "an ended subscription's own entries go, and the rig's libraries have more of them",
  ],
  [
    "(SELECT COUNT(*) FROM page_comments WHERE user_id = ?2 AND author = 'assistant'",
    "an assistant's comments of a day are counted as one is stored (decision 1816), and a library has few comments",
  ],
];

const SMALL = 30;
const LARGE = 330;
const CHANGES = changesOf(IN_STORE);
const STAGES = Object.keys(MESSAGES) as PipelineMessage["stage"][];

const all: Cost[] = [];
const met = new Set<string>();

/** What went wrong with one change or stage: how it ended, and each statement that read more. */
async function compare(measure: (items: number, each?: Each) => Promise<Cost[]>) {
  const run = async (items: number) => {
    const rows = new Map<string, number>();
    const costs = await measure(items, (_name, sql, read) => {
      const words = sql.replace(/\s+/g, " ").trim();
      rows.set(words, (rows.get(words) ?? 0) + read);
    });
    return { costs, rows };
  };
  const small = await run(SMALL);
  const large = await run(LARGE);
  all.push(...large.costs);
  const problems: string[] = [];
  const name = large.costs[0]?.name;
  for (const cost of large.costs) {
    const was = small.costs.find((c) => c.name === cost.name);
    if (was?.status !== cost.status)
      problems.push(`${cost.name}: ended "${was?.status}", then "${cost.status}"`);
    else if (Number(cost.status) >= 300) problems.push(`${cost.name}: answered ${cost.status}`);
  }
  for (const [sql, rows] of large.rows) {
    const was = small.rows.get(sql) ?? 0;
    // A handful of rows is noise; a library's worth is not.
    if (rows <= was + 20) continue;
    const listed = GROWS.find(([words]) => sql.includes(words));
    if (listed) met.add(listed[0]);
    else problems.push(`${name}: ${was} rows, then ${rows}: ${sql.slice(0, 260)}`);
  }
  return problems;
}

// One object cannot open another under `STORE=1`, and the report has a run of its own.
describe.skipIf(Boolean(env.STORE) || Boolean(env.LOAD))("growth with the library", () => {
  it("a change costs the same however large the member's own library is", async () => {
    expect(CHANGES.length).toBeGreaterThan(50);
    const problems: string[] = [];
    for (const o of CHANGES)
      problems.push(...(await compare((items, each) => measureChange(o, items, each))));
    expect(problems.join("\n")).toBe("");
  }, 600_000);

  it("so does a stage of the pipeline", async () => {
    const problems: string[] = [];
    for (const stage of STAGES)
      problems.push(
        ...(await compare(async (items, each) => [await measureStage(stage, items, each)])),
      );
    expect(problems.join("\n")).toBe("");
    expect(report("Changes", all)).toContain("| `POST /items` |");
  }, 240_000);
});
