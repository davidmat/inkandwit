/**
 * What every read of the API and every step of the schedule costs the database (issue #438): the
 * load rig calls them with a database that counts (`counting.ts`), as one member whose library
 * holds one of everything (`seed` of the isolation test) and a bulk of items beside it.
 */
import { JOB_NAMES } from "@library/schema";
import { CONTRACT } from "@library/schema/contract";
import { runJob } from "../../src/jobs";
import { call, settleBackground, testEnv } from "../helpers";
import type { Library } from "../isolation-seed";
import { pathFor } from "../owned";
import { counting, type Tally } from "./counting";

/**
 * Reads the rig does not call: the hand-offs to another site and Google's return (they redirect),
 * a stream that stays open, the admin's pages (not a member's read), and what answers from the
 * build alone.
 */
const NOT_CALLED = new Set([
  "/health",
  "/openapi.json",
  "/assistant-sign-in",
  "/extension-sign-in",
  "/bench-sign-in",
  "/admin-sign-in",
  "/auth/google/callback",
  "/chat/{id}/stream",
  "/push/key",
]);
/** The query a read needs to do its work. */
const QUERIES: Record<string, string> = {
  "/search": "?q=library+harbour",
  "/changes": "?since=0",
  "/items": "?shelf=reading",
  "/entries": "?state=unread",
  "/sources": "?kind=feed",
  "/sources/export": "?kind=feed",
};
/** Reads of a file the seeded item does not have: "not found" is their answer, after a look. */
export const NO_FILE = new Set([
  "GET /items/{id}/file",
  "GET /items/{id}/assets/{name}",
  "GET /items/{id}/layout",
  "GET /highlights/{id}/media",
]);

export interface Cost extends Tally {
  name: string;
  status: number | string;
  /** The whole call by the clock, with the Worker's own work. */
  ms: number;
}

/** Every `GET` of the contract a member can call, as the member. */
export async function measureReads(
  member: { cookie: string },
  library: Library,
  each?: (read: string, sql: string, rowsRead: number) => void,
): Promise<Cost[]> {
  let read = "";
  const counted = counting(testEnv.DB, each && ((sql, rowsRead) => each(read, sql, rowsRead)));
  const environment = { ...testEnv, DB: counted.db };
  const costs: Cost[] = [];
  for (const o of CONTRACT) {
    if (o.method !== "get" || o.admin || NOT_CALLED.has(o.path)) continue;
    const path = pathFor(o, library);
    if (!path) throw new Error(`${o.path}: no line in OWNED`);
    counted.take();
    read = `GET ${o.path}`;
    const from = performance.now();
    const response = await call(
      `${path}${QUERIES[o.path] ?? ""}`,
      { cookie: member.cookie },
      environment,
    );
    await response.arrayBuffer();
    const ms = performance.now() - from;
    await settleBackground();
    costs.push({ name: `GET ${o.path}`, status: response.status, ms, ...counted.take() });
  }
  return costs;
}

/**
 * Every step of the schedule, as a tick runs it: with whatever is due, which the rig keeps at
 * nothing. `db` is the database the steps run on, and `each` hears every statement.
 */
export async function measureSteps(
  db: D1Database = testEnv.DB,
  each?: (step: string, sql: string, rowsRead: number) => void,
): Promise<Cost[]> {
  let step = "";
  const counted = counting(db, each && ((sql, rowsRead) => each(step, sql, rowsRead)));
  const environment = { ...testEnv, DB: counted.db };
  const costs: Cost[] = [];
  // A step that does something once a day does it in the day's first quarter of an hour: the
  // rig measures a tick like the other ninety-five.
  const QUARTER = 15 * 60_000;
  const at = Date.now() % 86_400_000 < QUARTER ? Date.now() + QUARTER : Date.now();
  for (const job of JOB_NAMES) {
    counted.take();
    step = `step ${job}`;
    const from = performance.now();
    let status: string = "ok";
    try {
      await runJob(environment, job, false, at);
    } catch (error) {
      status = `failed: ${error instanceof Error ? error.message.slice(0, 80) : "error"}`;
    }
    const ms = performance.now() - from;
    await settleBackground();
    costs.push({ name: `step ${job}`, status, ms, ...counted.take() });
  }
  return costs;
}

const WHOLE = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });
/** The costs as a Markdown table, for `docs/scaling.md`. */
export function report(title: string, costs: Cost[]): string {
  const rows = [...costs]
    .sort((a, b) => b.rowsRead - a.rowsRead)
    .map(
      (cost) =>
        `| \`${cost.name}\` | ${WHOLE.format(cost.rowsRead)} | ${cost.statements} | ${WHOLE.format(cost.sqlMs)} | ${WHOLE.format(cost.ms)} | ${cost.status} |`,
    );
  return [
    `#### ${title}`,
    "",
    "| Call | Rows read | Statements | In the database, ms | In all, ms | Answer |",
    "|---|---|---|---|---|---|",
    ...rows,
  ].join("\n");
}
